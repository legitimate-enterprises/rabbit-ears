// An extension for the specs to register: a manifest, a register endpoint that takes pairing
// code TEST-CODE, a page whose element shows the host's path and pings the extension's API, and
// that API, which answers the account id the server says is calling.
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export const PAIRING_CODE = "TEST-CODE";

const manifest = {
  manifest: 1,
  id: "fake",
  name: "Fake Extension",
  version: "1.0.0",
  description: "Stands in for an extension in the specs.",
  register: "/register",
  webhook: "/webhook",
  operations: ["listLibraries"],
  events: ["library"],
  admin: {
    entry: "admin.js",
    nav: [
      { title: "Fake things", path: "things" },
      { title: "Fake other", path: "other" },
    ],
  },
};

// Adds no CSS: the card is styled by the admin's own classes.
const page = `
class FakeExtension extends HTMLElement {
  set host(host) {
    this._host = host;
    if (!this.firstChild) {
      this.innerHTML =
        '<div class="card"><h2></h2><button type="button" class="ib">Ping</button><button type="button" class="ib go">Go</button><p class="answer"></p></div>';
      this.querySelector(".go").addEventListener("click", () => this._host.navigate("things/9"));
      this.querySelector("button").addEventListener("click", async () => {
        const res = await this._host.fetch("/ping");
        this.querySelector(".answer").textContent = "Account " + (await res.json()).accountId;
      });
    }
    this.querySelector("h2").textContent = host.path;
  }
}
customElements.define("re-ext-fake", FakeExtension);
`;

const body = async (req: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  try {
    return JSON.parse(Buffer.concat(chunks).toString() || "{}");
  } catch {
    return undefined;
  }
};

/** Starts the extension on a free local port; stop() ends it. */
export async function startFakeExtension() {
  let secret = "";
  const server: Server = createServer(async (req, res) => {
    const send = (status: number, type: string, text: string) =>
      res.writeHead(status, { "Content-Type": type }).end(text);
    const path = (req.url ?? "").split("?")[0];
    if (req.method === "GET" && path === "/manifest.json")
      return send(200, "application/json", JSON.stringify(manifest));
    if (req.method === "POST" && path === "/register") {
      const reg = await body(req);
      if (!reg) return send(400, "text/plain", "not JSON");
      if (reg.pairingCode !== PAIRING_CODE) return send(403, "text/plain", "wrong pairing code");
      secret = reg.proxySecret;
      return send(204, "text/plain", "");
    }
    if (req.method === "POST" && path === "/webhook") return send(204, "text/plain", "");
    if (req.method === "GET" && path === "/ui/admin.js") return send(200, "text/javascript", page);
    if (req.method === "GET" && path === "/api/ping") {
      if (!secret || req.headers["x-rabbit-ears-extension-secret"] !== secret)
        return send(401, "text/plain", "not the server");
      return send(
        200,
        "application/json",
        JSON.stringify({ accountId: req.headers["x-rabbit-ears-account-id"] }),
      );
    }
    send(404, "text/plain", "not found");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    stop: () =>
      new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}
