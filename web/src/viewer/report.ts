// Errors that reach the person, sent as they are to the server for the
// admin's Logs, which scrubs, cuts and names them. They are held in memory
// only and go once, with the next signed-in request that succeeds; a page
// closed before then takes them with it.
import { API_BASE, type Schemas } from "../api/client";

type Entry = Schemas["ClientError"];
type Fetch = (req: Request) => Promise<Response>;

/** The server's batch limit. */
const HELD = 25;
const RECENT = 10;

export class Reporter {
  /** The app's version, the server's own, once /health has said it. */
  version = "";
  private held: Entry[] = [];
  /** Each error taken, by context and message, so none is taken twice. */
  private seen = new Set<string>();
  /** The last RECENT errors taken, newest first, for the Troubleshooting page. */
  recent: Entry[] = [];

  constructor(private now = () => Date.now()) {}

  report(context: string, e: unknown) {
    const err = e instanceof Error ? e : undefined;
    const message = (err ? err.message || err.name : String(e)) || "Unknown error";
    const key = `${context}\n${message}`;
    if (this.seen.has(key) || this.held.length >= HELD) return;
    this.seen.add(key);
    const entry: Entry = {
      at: new Date(this.now()).toISOString(),
      message,
      context,
      level: "error",
      ...(err?.stack && { detail: err.stack }),
    };
    this.held.push(entry);
    this.recent = [entry, ...this.recent].slice(0, RECENT);
  }

  /** fetch, sending what is held after each signed-in response that succeeds. */
  wrap(fetch?: Fetch): Fetch {
    return async (req) => {
      const auth = req.headers.get("Authorization");
      const res = await (fetch ?? globalThis.fetch)(req);
      if (res.ok && auth && this.held.length)
        this.send(fetch ?? globalThis.fetch, new URL(API_BASE + "/client-errors", req.url), auth);
      return res;
    };
  }

  private send(fetch: Fetch, url: URL, auth: string) {
    const body = {
      appVersion: this.version || "unknown",
      osVersion: navigator.userAgent || "unknown",
      entries: this.held.splice(0),
    };
    fetch(
      new Request(url, {
        method: "POST",
        headers: { Authorization: auth, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    ).catch(() => {});
  }
}

export const reporter = new Reporter();
export const report = (context: string, e: unknown) => reporter.report(context, e);

/** Reports what nothing caught. */
export function listen() {
  window.addEventListener("error", (e) => report("uncaught", e.error ?? e.message));
  window.addEventListener("unhandledrejection", (e) => report("unhandled", e.reason));
}
