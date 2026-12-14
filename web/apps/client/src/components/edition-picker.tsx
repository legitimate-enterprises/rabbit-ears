// The Edition rows of a movie's More menu: a radio group, a pick running on and leaving the menu
// open with the pick checked.
import { editionLabel, type Edition } from "@rabbit-ears/core/editions";
import { MenuRow } from "./menu-rows";

export function EditionRows({
  editions,
  current,
  onPick,
}: {
  editions: Edition[];
  current: string;
  onPick: (id: string) => void;
}) {
  return (
    <>
      <div className="cap" role="presentation">
        Edition
      </div>
      {editions.map((e) => (
        <MenuRow key={e.id} radio keep checked={e.id === current} onSelect={() => onPick(e.id)}>
          {editionLabel(e)}
        </MenuRow>
      ))}
    </>
  );
}
