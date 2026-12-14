/** What a page shows until it is ported from the legacy app in web/src/. */
export function NotPorted({ name }: { name: string }) {
  return (
    <div className="stack">
      <div className="head">
        <h1>{name}</h1>
        <span className="sub">This page is not yet ported.</span>
      </div>
    </div>
  );
}
