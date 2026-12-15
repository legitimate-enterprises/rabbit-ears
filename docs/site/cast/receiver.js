// Rabbit Ears Cast Web Receiver: the CAF glue around logic.js. A sender
// LOADs a stream with customData {server, stream, sessionId}; from then on
// the receiver reports position, retunes stations, picks up fallbacks and
// ends the session itself, by the stream key.
import {
  NS,
  afterError,
  afterRetune,
  finished,
  keyUrl,
  loadPlan,
  positionReport,
  snapshot,
  stationMetadata,
} from "./logic.js";

const { messages, events, system } = cast.framework;
const context = cast.framework.CastReceiverContext.getInstance();
const player = context.getPlayerManager();
const HLS = "application/x-mpegurl";
const JSON_HEADERS = { "Content-Type": "application/json" };
const idle = document.getElementById("idle");
const note = document.getElementById("note");
const probe = document.createElement("video");

// The session in play: its load plan plus station, streamUrl, media and last
// position (s). A retune or fallback replaces it with a new object.
let cur;
let retuneTimer;
let closeTimer;

const call = (c, path, init) => fetch(keyUrl(c.server, c.key) + path, init);
const broadcast = (msg) => context.sendCustomMessage(NS, undefined, msg);

function showIdle(text) {
  idle.hidden = false;
  note.textContent = text ?? "";
  clearTimeout(closeTimer);
  // The SDK's own idle timeout is off so an off-air wait survives it.
  if (!text) closeTimer = setTimeout(() => context.stop(), 5 * 60_000);
}

/** Fills a LOAD from its customData and makes it the session in play. */
function apply(req) {
  const plan = loadPlan(req.customData, req.currentTime ?? undefined);
  if (!plan) return req;
  // A new LOAD over another session leaves that one to the server's timeout otherwise.
  if (cur && cur.key !== plan.key && !cur.done)
    call(cur, `?positionMs=${Math.round((cur.last ?? 0) * 1000)}`, { method: "DELETE" }).catch(
      () => {},
    );
  const m = req.media;
  m.contentId ||= plan.url;
  m.contentUrl = plan.url;
  if (plan.hls) {
    m.contentType = HLS;
    m.hlsSegmentFormat = messages.HlsSegmentFormat.FMP4;
    m.hlsVideoSegmentFormat = messages.HlsVideoSegmentFormat.FMP4;
  } else if (!m.contentType || m.contentType === HLS) {
    // shortcut: a fallback from HLS to a file has no file type to hand; the player sniffs it.
    m.contentType = "video/mp4";
  }
  m.tracks = plan.tracks.map((t) => {
    const tr = new messages.Track(t.trackId, messages.TrackType.TEXT);
    tr.trackContentId = t.url;
    tr.trackContentType = "text/vtt";
    tr.subtype = messages.TextTrackType.SUBTITLES;
    tr.name = t.name;
    tr.language = t.language;
    return tr;
  });
  m.metadata ??= new messages.GenericMediaMetadata();
  m.metadata.images = [new messages.Image(plan.image)];
  if (plan.currentTime === undefined) delete req.currentTime;
  else req.currentTime = plan.currentTime;
  req.activeTrackIds = plan.activeTrackIds;
  const s = req.customData.stream;
  // Our own load passes through here again; a fallback keeps the key but not the URL.
  if (cur?.key !== plan.key || cur.streamUrl !== s.streamUrl)
    cur = {
      ...plan,
      streamUrl: s.streamUrl,
      live: !!s.live,
      station: m.streamType === messages.StreamType.LIVE,
      media: m,
      last: plan.currentTime ?? 0,
    };
  idle.hidden = true;
  clearTimeout(closeTimer);
  clearTimeout(retuneTimer);
  return req;
}

/** Loads a stream the receiver got itself, and tells the senders. */
function play(c, stream, meta = {}) {
  const req = new messages.LoadRequestData();
  req.media = new messages.MediaInformation();
  req.media.streamType = c.media.streamType;
  req.media.contentType = c.media.contentType;
  req.media.metadata = c.media.metadata;
  if (meta.title) {
    req.media.metadata = new messages.GenericMediaMetadata();
    req.media.metadata.title = meta.title;
    req.media.metadata.subtitle = meta.subtitle;
  }
  req.autoplay = true;
  req.customData = { server: c.server, stream, sessionId: stream.sessionId };
  apply(req);
  broadcast({ type: "stream", stream });
  player.load(req);
}

function end(c, reason, seconds) {
  if (c.done) return;
  c.done = true;
  if (c === cur) cur = undefined;
  clearTimeout(retuneTimer);
  const positionMs = Math.round(seconds * 1000);
  call(c, `?positionMs=${positionMs}`, { method: "DELETE", keepalive: true }).catch(() => {});
  if (reason) broadcast({ type: "ended", reason, positionMs });
  showIdle();
}

async function retune(c) {
  const res = await call(c, "/retune", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({ live: c.live }),
  }).catch(() => undefined);
  const next = afterRetune(res?.status, await res?.json().catch(() => undefined), Date.now());
  if (c !== cur) return;
  if (next.do === "load") {
    c.done = true; // the server ended it
    play(c, next.stream, stationMetadata(next.onAir));
  } else if (next.do === "wait") {
    showIdle("Off the air");
    retuneTimer = setTimeout(() => retune(c), next.ms);
  } else end(c, "error", c.last);
}

async function recover(c) {
  if (c.recovering) return;
  c.recovering = true;
  const res = await call(c, "").catch(() => undefined);
  const next = afterError(c.streamUrl, res?.status, await res?.json().catch(() => undefined));
  if (c !== cur) return;
  if (next.do === "load") play(c, next.stream);
  else end(c, "error", c.last);
}

const stopped = (state) =>
  state === messages.PlayerState.PAUSED || state === messages.PlayerState.IDLE;

function report() {
  const c = cur;
  if (!c) return;
  const state = player.getPlayerState();
  const t = player.getCurrentTimeSec();
  if (state !== messages.PlayerState.IDLE && Number.isFinite(t)) c.last = t;
  const paused = stopped(state);
  call(c, "/position", {
    method: "PUT",
    headers: JSON_HEADERS,
    body: JSON.stringify(positionReport(c.last, paused)),
  }).catch(() => {});
}

player.setMessageInterceptor(messages.MessageType.LOAD, apply);
// Only while playing: each report rewrites the profile's watch state. PAUSE reports once.
setInterval(() => !stopped(player.getPlayerState()) && report(), 10_000);
player.addEventListener(events.EventType.PAUSE, report);
player.addEventListener(events.EventType.SEEKED, report);
player.addEventListener(events.EventType.MEDIA_FINISHED, (e) => {
  const c = cur;
  if (!c) return;
  if (Number.isFinite(e.currentMediaTime)) c.last = e.currentMediaTime;
  const reason = Object.keys(events.EndedReason).find(
    (k) => events.EndedReason[k] === e.endedReason,
  );
  const step = finished(reason, c.station);
  if (step === "retune") retune(c);
  else if (step === "recover") recover(c);
  else if (step !== "ignore") end(c, step, c.last);
});
// A load that fails never finishes; it leaves the player idle.
player.addEventListener(events.EventType.ERROR, () => {
  if (cur && player.getPlayerState() === messages.PlayerState.IDLE) recover(cur);
});

const capabilities = () => ({
  type: "capabilities",
  snapshot: snapshot({
    canDisplay: (mime, codecs, w, h, fps) => context.canDisplayType(mime, codecs, w, h, fps),
    mse: (mime) => MediaSource.isTypeSupported(mime),
    canPlayType: (mime) => probe.canPlayType(mime),
    hdr: !!context.getDeviceCapabilities()?.[system.DeviceCapabilities.IS_HDR_SUPPORTED],
  }),
});
context.addCustomMessageListener(NS, (e) => {
  if (e.data?.type === "getCapabilities") context.sendCustomMessage(NS, e.senderId, capabilities());
});
context.addEventListener(system.EventType.SENDER_CONNECTED, (e) =>
  context.sendCustomMessage(NS, e.senderId, capabilities()),
);
context.addEventListener(system.EventType.SHUTDOWN, () => cur && end(cur, undefined, cur.last));

showIdle();
context.start({
  customNamespaces: { [NS]: system.MessageType.JSON },
  disableIdleTimeout: true,
});
