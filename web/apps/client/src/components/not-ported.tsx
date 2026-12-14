/** What a page shows until it is ported from the legacy app in web/src/. */
export function NotPorted({ name }: { name: string }) {
  return (
    <div className="not-ported">
      <h1>{name}</h1>
      <p className="sub">This page is not yet ported.</p>
    </div>
  );
}
