// The app's icons: one 24-unit stroke path each, drawn in the current color.
const PATHS: Record<string, string> = {
  play: "M7 4v16l13-8z",
  pause: "M6 4h3v16H6zM15 4h3v16h-3z",
  back: "M15 5l-7 7 7 7",
  ahead: "M9 5l7 7-7 7",
  check: "M5 12l5 5 9-10",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  ring: "M12 4a8 8 0 1 0 0 16 8 8 0 1 0 0-16z",
  half: "M12 4a8 8 0 0 0 0 16z",
  select: "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18zM8 12.5l2.8 2.8L16 9.5",
  back10: "M12 5a7 7 0 1 1-7 7M12 1v8L8 5z",
  fwd10: "M12 5a7 7 0 1 0 7 7M12 1v8l4-4z",
  mute: "M4 9v6h4l5 4V5L8 9zM16 9l5 6M21 9l-5 6",
  vol: "M4 9v6h4l5 4V5L8 9zM16 8a5 5 0 0 1 0 8",
  cc: "M3 6h18v12H3zM8 11h3M14 11h3M8 14h3M14 14h3",
  next: "M5 5l9 7-9 7zM17 5v14",
  full: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
  pip: "M3 5h18v14H3zM12 12h7v5h-7z",
  cast: "M2 8V6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-6M2 12a9 9 0 0 1 8 8M2 16a5 5 0 0 1 4 4M2 20h.01",
  airplay:
    "M5 17H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-1M12 15l5 6H7z",
  lock: "M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3",
  plus: "M12 5v14M5 12h14",
  edit: "M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z",
  chev: "M6 15l6-6 6 6",
  down: "M6 9l6 6 6-6",
  filter: "M4 6h16M7 12h10M10 18h4",
  tv: "M3 5h18v13H3zM8 21h8",
  prev: "M19 5l-9 7 9 7zM7 5v14",
  shuffle: "M3 7h4l10 10h4M3 17h4l10-10h4M18 4l3 3-3 3M18 14l3 3-3 3",
  repeat: "M4 11V9a3 3 0 0 1 3-3h13M17 3l3 3-3 3M20 13v2a3 3 0 0 1-3 3H4M7 21l-3-3 3-3",
  x: "M6 6l12 12M18 6L6 18",
  out: "M9 5h10v10M19 5L5 19",
  stop: "M7 7h10v10H7z",
  info: "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18zM12 11v6M12 7.5v.01",
  users:
    "M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 19c0-3 3-5 6-5s6 2 6 5M16 5a3 3 0 0 1 0 6M18 14c2 .5 3 2 3 5",
  // What a tile shows while its image loads, and when it has none.
  movie: "M4 4h16v16H4zM8 4v16M16 4v16M4 9h4M4 15h4M16 9h4M16 15h4",
  show: "M3 5h18v13H3zM8 21h8",
  album: "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18zM12 10a2 2 0 1 0 0 4 2 2 0 1 0 0-4z",
  artist: "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3",
  song: "M9 18V5l11-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z",
  channel: "M3 5h18v11H3zM8 20h8M12 16v4",
  video: "M3 6h18v12H3zM10 9l5 3-5 3z",
  playlist: "M4 6h16M4 11h16M4 16h8M17 20a2 2 0 1 0 0-4 2 2 0 1 0 0 4zM19 18v-6l3 1",
  station:
    "M12 10a2 2 0 1 0 0 4 2 2 0 1 0 0-4zM7.5 8a6 6 0 0 0 0 8M16.5 8a6 6 0 0 1 0 8M4.5 5a10 10 0 0 0 0 14M19.5 5a10 10 0 0 1 0 14",
  collection: "M8 8h12v12H8zM4 16V4h12",
  // A sort order.
  order: "M8 20V4M4 8l4-4 4 4M16 4v16M12 16l4 4 4-4",
  person: "M12 4a4 4 0 1 0 0 8 4 4 0 1 0 0-8zM4 20c0-4 4-6 8-6s8 2 8 6",
  house: "M3 11 12 4l9 7v9H3z",
  sparkle:
    "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z",
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 1 0 0-8zM12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4",
  star: "M12 3l2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-2.9-5.6 2.9 1.1-6.2L3 9.6l6.2-.9z",
};

/** Drawn filled rather than outlined. */
const FILLED = new Set(["play", "pause", "stop"]);

export function Icon({ name, size = 20, fill }: { name: string; size?: number; fill?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
      fill={fill ?? (FILLED.has(name) ? "currentColor" : "none")}
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={PATHS[name] ?? ""} />
    </svg>
  );
}

/** The brand mark: rabbit ears over a set. */
export function Logo({ size = 24 }: { size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ color: "var(--amber)" }}
    >
      <path d="M12 13 6 3M12 13l6-10" />
      <rect x={4} y={13} width={16} height={8} rx={2} />
    </svg>
  );
}
