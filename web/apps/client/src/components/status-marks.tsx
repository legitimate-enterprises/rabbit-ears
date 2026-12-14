// The marks a list carries: Shared and Smart, as they sit over a tile's art, after the name of a
// list drawn without art, and beside the name on its own page.
import { Icon } from "@rabbit-ears/web-ui";
import { statusBadges } from "@rabbit-ears/core/playlists";

type Status = { shared?: boolean; smart?: boolean };

const NAMES = { Shared: "Shared", Smart: "Smart Playlist" } as const;
const ICONS = { Shared: "users", Smart: "sparkle" } as const;

const Badge = ({ label, size }: { label: keyof typeof NAMES; size: number }) => (
  <span role="img" aria-label={NAMES[label]} title={NAMES[label]}>
    <Icon name={ICONS[label]} size={size} />
  </span>
);

/** The marks over a tile's art, stacking leftward from its bottom-right corner; none when there are none. */
export function StatusMarks({ e, extra }: { e: Status; extra?: React.ReactNode }) {
  const badges = statusBadges(e);
  if (!badges.length && !extra) return null;
  return (
    <div className="marks">
      {badges.map((b) => (
        <Badge key={b} label={b} size={14} />
      ))}
      {extra}
    </div>
  );
}

/** The badges after the name of a list shown without artwork. */
export function NameBadges({ e }: { e: Status }) {
  return statusBadges(e).map((b) => (
    <span className="nb" key={b}>
      <Badge label={b} size={12} />
    </span>
  ));
}

/** The mark beside a smart list's name. */
export const SmartBadge = () => (
  <span className="smart" role="img" aria-label={NAMES.Smart} title={NAMES.Smart}>
    <Icon name="sparkle" size={18} />
  </span>
);

/** Whether a list's art carries marks, and so must stay in the accessibility tree. */
export const marked = (e: Status) => statusBadges(e).length > 0;
