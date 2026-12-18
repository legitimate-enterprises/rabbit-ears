// An extension's page: the host it is handed, and what shows when its module does not load.
import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { calls, page, renderAdmin, shell, until } from "../test-support";
import { LOAD_MS, loader, makeHost, type ExtensionHost } from "./extension-page";

const extension = (extra = {}) => ({
  id: uid(5),
  slug: "fake",
  name: "Fake",
  version: "1.0.0",
  baseUrl: "http://fake.local:9000",
  serverUrl: "http://den.local",
  entry: "admin.js",
  nav: [{ title: "Fake things", path: "things" }],
  apiKeyId: uid(6),
  webhookId: uid(7),
  operations: [],
  events: [],
  createdAt: "",
  modifiedAt: "",
  ...extra,
});

const hosts: ExtensionHost[] = [];
customElements.define(
  "re-ext-fake",
  class extends HTMLElement {
    set host(h: ExtensionHost) {
      hosts.push(h);
    }
  },
);
customElements.define(
  "re-ext-throws",
  class extends HTMLElement {
    constructor() {
      super();
      throw new Error("no");
    }
  },
);
customElements.define(
  "re-ext-rejects",
  class extends HTMLElement {
    set host(_: ExtensionHost) {
      throw new Error("no");
    }
  },
);

const open = (slug: string, path = "servers") =>
  renderAdmin(`/x/${slug}/${path}`, shell({ "GET /extensions": page([extension({ slug })]) }));

afterEach(() => vi.useRealTimers());

beforeEach(() => {
  hosts.length = 0;
  calls.length = 0;
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("the extension host", () => {
  it("calls the extension's API with the admin's token, keeping the caller's own headers", async () => {
    localStorage.setItem("rabbit-ears.admin.token", "tok");
    const seen = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("ok"));
    const host = makeHost("fake", "servers/3", () => {});
    await host.fetch("/ping?x=1", { method: "POST", headers: { "X-Mine": "1" } });
    const [url, init] = seen.mock.calls[0];
    expect(url).toBe("/api/v2/ext/fake/api/ping?x=1");
    expect(init?.method).toBe("POST");
    const h = new Headers(init?.headers);
    expect(h.get("Authorization")).toBe("Bearer tok");
    expect(h.get("X-Mine")).toBe("1");
  });

  it("names the sub-path and moves the admin under the extension", () => {
    const go = vi.fn();
    const host = makeHost("fake", "servers/3", go);
    expect(host).toMatchObject({ version: 1, path: "servers/3" });
    host.navigate("/servers/4");
    expect(go).toHaveBeenCalledWith("/x/fake/servers/4");
  });
});

describe("an extension's page", () => {
  it("shows that the extension is not answering when its module will not load", async () => {
    open("fake");
    expect((await screen.findByRole("alert")).textContent).toBe("This extension is not answering");
  });

  it("mounts one element, which keeps receiving a new host as the path moves", async () => {
    vi.spyOn(loader, "import").mockResolvedValue({});
    open("fake", "servers/3");
    await until(() => hosts.length === 1);
    expect(hosts[0].path).toBe("servers/3");
    const el = document.querySelector("re-ext-fake")!;
    act(() => hosts[0].navigate("other"));
    await until(() => hosts.length === 2);
    expect(hosts[1]).not.toBe(hosts[0]);
    expect(hosts[1].path).toBe("other");
    expect(location.pathname).toBe("/admin/x/fake/other");
    expect(document.querySelector("re-ext-fake")).toBe(el);
  });

  it("is not answering when the element's constructor throws", async () => {
    vi.spyOn(loader, "import").mockResolvedValue({});
    // The browser reports the constructor's error to the window, as jsdom does.
    const mute = (e: ErrorEvent) => e.preventDefault();
    window.addEventListener("error", mute);
    onTestFinished(() => window.removeEventListener("error", mute));
    open("throws");
    expect((await screen.findByRole("alert")).textContent).toBe("This extension is not answering");
  });

  it("is not answering when the element refuses its host", async () => {
    vi.spyOn(loader, "import").mockResolvedValue({});
    open("rejects");
    expect((await screen.findByRole("alert")).textContent).toBe("This extension is not answering");
  });

  it("is not answering when the module takes more than 10 seconds", async () => {
    vi.spyOn(loader, "import").mockReturnValue(new Promise(() => {}));
    // The fake clock moves only as the test moves it.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    open("fake");
    // The page's own timer starts as it mounts; step 1 ms at a time until it has.
    for (let i = 0; i < 1000 && !document.querySelector(".stack"); i++)
      await act(() => vi.advanceTimersByTimeAsync(1));
    expect(document.querySelector(".stack")).not.toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(LOAD_MS - 5));
    expect(screen.queryByRole("alert")).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(screen.getByRole("alert").textContent).toBe("This extension is not answering");
  });

  it("returns to Extensions for a slug that is not registered", async () => {
    renderAdmin("/x/gone/servers", shell({ "GET /extensions": page([]) }));
    await screen.findByRole("heading", { name: "Extensions", level: 1 });
    expect(location.pathname).toBe("/admin/extensions");
  });
});
