import { beforeEach, describe, expect, it } from "vitest";
import { Reporter } from "./report";

type Batch = { appVersion: string; osVersion: string; entries: Record<string, string>[] };
type Sent = { url: string; auth: string | null; body: Batch };

describe("error reporter", () => {
  let now: number;
  let sent: Sent[];
  let answer: number;
  let r: Reporter;
  const inner = async (req: Request) => {
    if (req.url.endsWith("/client-errors")) {
      sent.push({
        url: req.url,
        auth: req.headers.get("Authorization"),
        body: (await req.json()) as Batch,
      });
      return new Response(null, { status: answer });
    }
    return new Response("{}", { status: req.url.endsWith("/fails") ? 500 : 200 });
  };
  // A send follows the response it rides on, which is not kept waiting for it.
  const get = async (path = "/me", token = "t1") => {
    await r.wrap(inner)(
      new Request(`http://srv/api/v2${path}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      }),
    );
    for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
  };

  beforeEach(() => {
    now = Date.parse("2026-03-01T12:00:00Z");
    sent = [];
    answer = 204;
    r = new Reporter(
      () => now,
      () => "TestOS 1.0",
    );
    r.version = "0.26.0";
  });

  it("sends what it holds with the next request that succeeds, as that request's device", async () => {
    const e = new Error("x is undefined");
    r.report("details", e);
    await get("/fails");
    expect(sent).toHaveLength(0);
    await get();
    expect(sent).toHaveLength(1);
    const { url, auth, body } = sent[0];
    expect(url).toBe("http://srv/api/v2/client-errors");
    expect(auth).toBe("Bearer t1");
    expect(body.appVersion).toBe("0.26.0");
    expect(body.osVersion).toBe("TestOS 1.0");
    expect(body.entries).toHaveLength(1);
    const [x] = body.entries;
    expect(x).toMatchObject({
      at: "2026-03-01T12:00:00.000Z",
      message: "x is undefined",
      context: "details",
      level: "error",
    });
    expect(x.detail).toBe(e.stack);
    expect(x).not.toHaveProperty("id");
    await get();
    expect(sent).toHaveLength(1);
  });

  it("holds errors until a signed-in request succeeds", async () => {
    r.report("home", "boom");
    await get("/health", "");
    expect(sent).toHaveLength(0);
    await get();
    expect(sent[0].body.entries[0].message).toBe("boom");
  });

  it("reports one error once, however often it happens", async () => {
    for (let i = 0; i < 3; i++) r.report("home", new Error("same"));
    r.report("details", new Error("same"));
    await get();
    expect(sent[0].body.entries.map((x) => x.context)).toEqual(["home", "details"]);
    r.report("home", new Error("same"));
    await get();
    expect(sent).toHaveLength(1);
  });

  it("sends a batch once, whatever the server answers", async () => {
    r.report("home", new Error("a"));
    answer = 503;
    await get();
    answer = 204;
    await get();
    expect(sent).toHaveLength(1);
  });

  it("sends its text as it is, for the server to scrub and cut, at most a batch's 25", async () => {
    const long = new Error("token=abc " + "m".repeat(2000));
    r.report("c".repeat(200), long);
    for (let i = 0; i < 30; i++) r.report("home", new Error(`e${i}`));
    await get();
    const [x] = sent[0].body.entries;
    expect([x.message, x.context]).toEqual([long.message, "c".repeat(200)]);
    expect(sent[0].body.entries).toHaveLength(25);
  });

  it("keeps the last 10 errors it took, newest first, for the Troubleshooting page", () => {
    for (let i = 0; i < 12; i++) r.report("ctx", new Error(`e${i}`));
    r.report("ctx", new Error("e11"));
    expect(r.recent.map((e) => e.message)).toEqual([
      "e11",
      "e10",
      "e9",
      "e8",
      "e7",
      "e6",
      "e5",
      "e4",
      "e3",
      "e2",
    ]);
  });
});
