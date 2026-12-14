// The bar along the bottom of art for a resume at fraction of the runtime, named for assistive tech.
export function WatchedBar({ fraction }: { fraction: number }) {
  return (
    <div className="bar" role="img" aria-label={`${Math.round(fraction * 100)} percent watched`}>
      <div style={{ width: `${Math.min(100, Math.max(0, fraction * 100))}%` }} />
    </div>
  );
}
