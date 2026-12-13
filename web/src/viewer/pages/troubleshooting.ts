import { ok } from "../../shared/api";
import { dialog, errorLine, h, showError } from "../../shared/dom";
import type { Ctx } from "../data";
import { deviceSnapshot } from "../device";
import type { Snapshot } from "../capabilities";
import { reporter } from "../report";
import { SECTIONS_KEY } from "../sections";

/** The server keeps this much of a report's detail. */
const DETAIL = 4000;

type Line = [label: string, value: string];

const capabilityLines = (s: Snapshot): Line[] => [
  ["Network", s.network.discoveredLocally ? "Home network" : "Away"],
  [
    "Video",
    s.decoder.videoCodecs.map((c) => `${c.codec} ${c.maxWidth}×${c.maxHeight}`).join(", ") ||
      "None",
  ],
  ["HDR", s.display.hdrFormats.join(", ") || "SDR"],
  ["Display", `${s.display.width}×${s.display.height}`],
  ["Audio", `${s.audioRoute.channels} channels`],
];

function lines(ctx: Ctx, snap?: Snapshot): Line[] {
  const { health, me, profile } = ctx;
  const errors = reporter.recent.map((e) => `${e.at} ${e.context}: ${e.message}`);
  return [
    ["App version", `${health.version} (the web app is the server's)`],
    ...(health.serverName ? [["Server name", health.serverName] as Line] : []),
    ["Server URL", location.origin],
    ["Server version", health.version],
    ["API version", health.version],
    ["Device", `${me.device.name} (${me.device.id})`],
    ...(me.household ? [["Household", me.household.name] as Line] : []),
    ["Profile", profile.name],
    ...(snap ? capabilityLines(snap) : []),
    ["Recent errors", errors.join("\n") || "None"],
  ];
}

/** The page as plain text, ending in the full capability snapshot. */
const report = (ctx: Ctx, snap?: Snapshot) =>
  lines(ctx, snap)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n") + (snap ? `\nCapabilities: ${JSON.stringify(snap)}` : "");

const detail = (title: string, text: string, el?: HTMLElement, callout?: string) =>
  h(
    "div.row",
    h(
      "span",
      h("b", title),
      h("br"),
      ...(callout ? [h("span.warn", callout), h("br")] : []),
      h("span.sub", text),
    ),
    el,
  );

function confirm(title: string, body: string, label: string, run: () => void) {
  const d = dialog(
    title,
    h(
      "form",
      {
        onsubmit: (e: Event) => {
          e.preventDefault();
          d.close();
          run();
        },
      },
      h("p.sub", body),
      h(
        "div.end",
        h("button.btn.s", { type: "button", onclick: () => d.close() }, "Cancel"),
        h("button.btn.p.danger", { type: "submit" }, label),
      ),
    ),
  );
}

/** Preferences > Troubleshooting: what this browser knows, two reports, and three ways to clear. */
export function troubleshooting(ctx: Ctx): Node[] {
  let snap: Snapshot | undefined;
  const details = h("div.details");
  const draw = () =>
    details.replaceChildren(
      ...lines(ctx, snap).map(([k, v]) =>
        h(
          "div.row",
          h("b", k),
          h("span.sub", ...v.split("\n").flatMap((l, i) => (i ? [h("br"), l] : [l]))),
        ),
      ),
    );
  draw();
  const ready = deviceSnapshot().then(
    (s) => ((snap = s), draw()),
    () => {},
  );

  const status = h("p.sub", { role: "status" });
  const err = errorLine();
  const say = (m: string) => {
    showError(err);
    status.textContent = m;
  };
  const fail = (x: unknown) => {
    status.textContent = "";
    showError(err, (x as Error).message);
  };
  const copy = h(
    "button.btn.s",
    {
      type: "button",
      onclick: async () => {
        await ready;
        try {
          await navigator.clipboard.writeText(report(ctx, snap));
          say("Copied");
        } catch (x) {
          fail(x);
        }
      },
    },
    "Copy details",
  );
  const send = h(
    "button.btn.s",
    {
      type: "button",
      onclick: async () => {
        await ready;
        try {
          await ok(
            ctx.api.POST("/client-errors", {
              body: {
                appVersion: ctx.health.version,
                osVersion: navigator.userAgent,
                entries: [
                  {
                    at: new Date().toISOString(),
                    message: "Troubleshooting details",
                    context: "troubleshooting",
                    level: "troubleshooting",
                    detail: report(ctx, snap).slice(0, DETAIL),
                  },
                ],
              },
            }),
          );
          say("Sent to your server");
        } catch (x) {
          fail(x);
        }
      },
    },
    "Send to server log",
  );

  const clearText = h("span.sub");
  const clear = h(
    "button.btn.s.danger",
    {
      type: "button",
      onclick: () =>
        confirm(
          "Clear cached data?",
          "This removes what this browser kept from your server and loads it again. You stay signed in, and your preferences stay.",
          "Clear",
          () => {
            ctx.cache.clear();
            try {
              localStorage.removeItem(SECTIONS_KEY);
            } catch {
              /* storage blocked: nothing kept */
            }
            history.replaceState(null, "", "#/");
            ctx.reload();
          },
        ),
    },
    "Clear cached data…",
  ) as HTMLButtonElement;
  const online = () => {
    clear.disabled = !navigator.onLine;
    clearText.textContent = navigator.onLine
      ? "Listings and the section list this browser kept."
      : "Needs a connection to your server";
  };
  online();
  // A page's work ends with the hashchange that replaces it.
  const gone = new AbortController();
  window.addEventListener("online", online, { signal: gone.signal });
  window.addEventListener("offline", online, { signal: gone.signal });
  window.addEventListener("hashchange", () => gone.abort(), { once: true });

  const reset = h(
    "button.btn.s.danger",
    {
      type: "button",
      onclick: () =>
        confirm(
          "Reset this browser?",
          "This removes everything Rabbit Ears keeps on this browser, preferences included, and signs out.",
          "Reset",
          () => {
            try {
              localStorage.clear();
              sessionStorage.clear();
            } catch {
              /* storage blocked: nothing kept */
            }
            history.replaceState(null, "", "#/");
            ctx.signOut();
          },
        ),
    },
    "Reset…",
  );

  return [
    h("h3.sec", "Details"),
    details,
    h("h3.sec", "Reports"),
    h("div.end", ...(navigator.clipboard ? [copy] : []), send),
    status,
    err,
    h("h3.sec", "Danger"),
    h("div.row", h("span", h("b", "Clear cached data"), h("br"), clearText), clear),
    detail(
      "Reset",
      "Removes everything this browser keeps, then signs out.",
      reset,
      "Nuke everything; the factory reset button.",
    ),
  ];
}
