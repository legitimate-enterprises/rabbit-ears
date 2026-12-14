// What a person must settle: identity reviews, files that cannot be streamed or are missing, and
// what failed. Each action reads the page again and the sidebar's count at once.
import { useState, type ReactNode } from "react";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { ok, paged, type Api, type Schemas } from "@rabbit-ears/core";
import { local } from "@rabbit-ears/core/admin-format";
import { runNow } from "@rabbit-ears/core/scan";
import { ErrorLine, messageOf } from "@rabbit-ears/web-ui";
import { Card, Confirming, Header, Sub, Table, Tag } from "../components/common";
import { playingTitle, scansOf, target } from "../components/dashboard-lookups";
import { useAdmin } from "../session";

type Review = Schemas["IdentityReview"];
type Evidence = Schemas["IdentityEvidence"];
type File = Schemas["MediaFile"];

const REASON: Record<Review["reason"], [string, string]> = {
  conflicting_identity: ["Conflicting ID", "warn"],
  invalid_identity: ["Invalid ID", "warn"],
  tied_candidates: ["Tied match", "warn"],
  conflicting_years: ["Conflicting years", "warn"],
  ambiguous_move: ["Ambiguous move", "warn"],
  no_match: ["No match", ""],
  unrecognized: ["Unrecognized file", ""],
};
// What a review with no evidence rests on.
const BARE: Partial<Record<Review["reason"], string>> = {
  no_match: "Nothing on TMDB by this name.",
  unrecognized: "Its name places it under no title.",
};
// The reasons a match made by hand settles; the rest an admin can only dismiss.
const MATCHABLE = new Set<Review["reason"]>([
  "conflicting_identity",
  "invalid_identity",
  "tied_candidates",
  "no_match",
]);
const PROVIDER: Record<NonNullable<Evidence["provider"]>, string> = {
  tmdb: "TMDB",
  tvdb: "TVDB",
  imdb: "IMDb",
  musicbrainz: "MusicBrainz",
};

const base = (path?: string) => path?.split("/").pop() ?? "";

/** The reason ffprobe gave, which ends its output after the path it could not read. */
const reason = (error: string) => error.trim().split("\n").pop()!.replace(/^.*: /, "");

/** "Crash (1996, CA)": a title with its year and country, as tied candidates differ. */
function named(e: Evidence) {
  const more = [e.year, e.country].filter(Boolean).join(", ");
  return e.title ? `${e.title}${more ? ` (${more})` : ""}` : more;
}

function said(e: Evidence) {
  const id = e.provider ? `${PROVIDER[e.provider]} ${e.externalId ?? ""}`.trim() : "";
  const facts = [id, named(e)].filter(Boolean).join(", ");
  if (e.role === "current") return `Matched now to ${facts}.`;
  if (e.role === "candidate") return `Could be ${facts || e.path}.`;
  return facts ? `${e.path ? base(e.path) : "Its name"} says ${facts}.` : `Was ${e.path}.`;
}

async function load(api: Api) {
  const q = (offset: number, query: Record<string, unknown> = {}) => ({
    params: { query: { limit: 200, offset, ...query } },
  });
  const files = (problem: Schemas["MediaFileProblem"]) =>
    paged((o) => ok(api.GET("/media-files", q(o, { problem }))));
  const [reviews, noDuration, unreadable, missing, tasks, conversions, libs] = await Promise.all([
    paged((o) => ok(api.GET("/identity-reviews", q(o, { dismissed: false })))),
    files("no_duration"),
    files("unreadable"),
    files("missing"),
    ok(api.GET("/tasks", { params: { query: { limit: 200 } } })),
    paged((o) => ok(api.GET("/conversions", q(o, { failed: true })))),
    ok(api.GET("/libraries")),
  ]);
  const converted = await Promise.all(
    conversions.map(async (c) => {
      const f = await ok(
        api.GET("/media-files/{mediaFileId}", { params: { path: { mediaFileId: c.mediaFileId } } }),
      );
      return { c, title: (await playingTitle(api, f.itemId)) ?? base(f.path) };
    }),
  );
  return {
    reviews,
    unstreamable: [...noDuration, ...unreadable],
    missing,
    tasks: tasks.items.filter((t) => t.lastRun?.status === "failed"),
    converted,
    library: new Map(libs.items.map((l) => [l.id, l.name])),
    scans: scansOf(tasks.items),
  };
}

/** A button whose failure shows above the cards and whose success reads the page again. */
function Act({
  label,
  run,
  primary = false,
  fail,
  settled,
}: {
  label: string;
  run: () => Promise<unknown>;
  primary?: boolean;
  fail: (message?: string) => void;
  settled: () => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className={primary ? "ib p" : "ib"}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        fail();
        try {
          await run();
          await settled();
        } catch (x) {
          fail(messageOf(x));
        }
        setBusy(false);
      }}
    >
      {label}
    </button>
  );
}

export default function AttentionPage() {
  const { api } = useAdmin();
  const qc = useQueryClient();
  const { data: d } = useSuspenseQuery({
    queryKey: ["attention-detail"],
    staleTime: 0,
    queryFn: () => load(api),
  });
  const [err, setErr] = useState<string>();
  const settled = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ["attention-count"] }),
      qc.invalidateQueries({ queryKey: ["attention-detail"] }),
    ]).catch((x) => setErr(messageOf(x)));
  const act = (label: string, run: () => Promise<unknown>, primary = false) => (
    <Act label={label} run={run} primary={primary} fail={setErr} settled={settled} />
  );
  const remove = (question: string, run: () => Promise<unknown>) => (
    <Confirming
      label="Remove"
      question={question}
      run={async () => {
        await run();
        await settled();
      }}
    />
  );
  const library = (id?: string) => (id === undefined ? "" : (d.library.get(id) ?? ""));
  const title = (f: File) => <b>{f.title ?? base(f.path)}</b>;

  const dismiss = (rv: Review) =>
    act(rv.reason === "conflicting_identity" ? "Keep match" : "Dismiss", () =>
      ok(
        api.PUT("/identity-reviews/{identityReviewId}", {
          params: { path: { identityReviewId: rv.id } },
          body: { dismissed: true },
        }),
      ),
    );
  const matches = (rv: Review): ReactNode[] => {
    const itemId = rv.itemId;
    if (
      itemId === undefined ||
      !MATCHABLE.has(rv.reason) ||
      (rv.itemKind !== "movie" && rv.itemKind !== "show")
    )
      return [];
    const cands = rv.evidence.filter((e) => e.role === "candidate" && e.provider === "tmdb");
    const folder = rv.reason === "conflicting_identity" && cands.length === 1;
    return cands.map((e) => (
      <span key={e.externalId}>
        {act(
          folder ? "Use the folder’s ID" : named(e) || `TMDB ${e.externalId}`,
          () =>
            ok(
              api.PUT("/items/{itemId}/metadata", {
                params: { path: { itemId } },
                body: {
                  provider: "tmdb",
                  providerId: Number(e.externalId),
                  status: "matched",
                  title: e.title,
                },
              }),
            ),
          folder,
        )}
      </span>
    ));
  };
  const found = (rv: Review) => {
    const lines = rv.evidence.length ? rv.evidence.map(said) : [BARE[rv.reason] ?? ""];
    return (
      <div>
        {lines[0]}
        {lines.slice(1).map((l, i) => (
          <div key={i} className="sub">
            {l}
          </div>
        ))}
      </div>
    );
  };

  const groups: [number, string][] = [
    [d.reviews.length, "identity"],
    [d.unstreamable.length, "playback"],
    [d.missing.length, "missing"],
    [d.tasks.length + d.converted.length, "failed"],
  ];
  const line = groups
    .filter(([n]) => n)
    .map(([n, what]) => `${n} ${what}`)
    .join(" · ");
  const cards: ReactNode[] = [];
  if (d.reviews.length)
    cards.push(
      <Card key="identity" title="Identity">
        <Table
          cols={["Title", "Library", "Problem", "What was found", ""]}
          empty=""
          rows={d.reviews.map((rv) => [
            <div key="t">
              <b>{rv.title ?? base(rv.path)}</b>
              <div className="sub">{rv.path ?? base(rv.evidence.find((e) => e.path)?.path)}</div>
            </div>,
            library(rv.libraryId),
            <Tag key="p" kind={REASON[rv.reason][1] || undefined}>
              {REASON[rv.reason][0]}
            </Tag>,
            found(rv),
            <span key="a">
              {matches(rv)}
              {dismiss(rv)}
            </span>,
          ])}
        />
      </Card>,
    );
  if (d.unstreamable.length)
    cards.push(
      <Card key="playback" title="Cannot be streamed">
        <Table
          cols={["File", "Library", "Problem", "What it means", ""]}
          empty=""
          rows={d.unstreamable.map((f) => [
            <div key="f">
              {title(f)}
              <div>
                <span className="path">{f.path}</span>
              </div>
            </div>,
            library(f.libraryId),
            f.probeFailedAt ? (
              <Tag key="p" kind="err">
                Unreadable
              </Tag>
            ) : (
              <Tag key="p" kind="warn">
                No duration
              </Tag>
            ),
            f.probeFailedAt ? (
              <div key="m">
                ffprobe could not read the file.
                <div className="sub" title={f.probeError ?? ""}>
                  {reason(f.probeError ?? "")}
                </div>
              </div>
            ) : (
              <div key="m">
                Plays only on devices that can play the file as it is.
                <div className="sub">
                  The file does not say how long it is, as an unfinished recording does not.
                </div>
              </div>
            ),
            act("Read again", () =>
              ok(
                api.POST("/media-files/{mediaFileId}/probe", {
                  params: { path: { mediaFileId: f.id } },
                }),
              ),
            ),
          ])}
        />
      </Card>,
    );
  if (d.missing.length)
    cards.push(
      <Card key="missing" title="Missing">
        <Table
          cols={["What", "Library", "Missing since", "Where it was", ""]}
          empty=""
          rows={d.missing.map((f) => {
            const scan = f.libraryId === undefined ? undefined : d.scans.get(f.libraryId);
            return [
              title(f),
              library(f.libraryId),
              <Sub key="s">{local(f.missingAt)}</Sub>,
              <span key="w" className="path">
                {f.path}
              </span>,
              <span key="a">
                {scan ? act("Scan now", () => runNow(api, scan)) : null}
                {remove(
                  `Remove the record of ${base(f.path)}? Its title goes with its last file.`,
                  () =>
                    ok(
                      api.DELETE("/media-files/{mediaFileId}", {
                        params: { path: { mediaFileId: f.id } },
                      }),
                    ),
                )}
              </span>,
            ];
          })}
        />
      </Card>,
    );
  if (d.tasks.length + d.converted.length)
    cards.push(
      <Card key="failed" title="Failed">
        <Table
          cols={["What", "When", "Error", ""]}
          empty=""
          rows={[
            ...d.tasks.map((t) => [
              <div key="n">
                <b>{t.name}</b> <Sub>· task</Sub>
              </div>,
              <Sub key="w">{local(t.lastRun!.finishedAt ?? t.lastRun!.startedAt)}</Sub>,
              <div key="e">
                {t.lastRun!.error ?? ""}
                {t.lastRun!.summary ? <div className="sub">{t.lastRun!.summary}</div> : null}
              </div>,
              act("Run now", () => runNow(api, t)),
            ]),
            ...d.converted.map(({ c, title }) => [
              <div key="n">
                <b>Download conversion</b>{" "}
                <Sub>
                  · {title} · {target(c)}
                </Sub>
              </div>,
              <Sub key="w">{local(c.finishedAt ?? c.createdAt)}</Sub>,
              c.error ?? "",
              remove("Remove this conversion and the downloads waiting on it?", () =>
                ok(
                  api.DELETE("/conversions/{conversionId}", {
                    params: { path: { conversionId: c.id } },
                  }),
                ),
              ),
            ]),
          ]}
        />
      </Card>,
    );
  return (
    <div className="stack">
      <Header title="Needs attention" caption={line} />
      <ErrorLine message={err} />
      {cards.length ? cards : <p className="sub">Nothing needs attention.</p>}
    </div>
  );
}
