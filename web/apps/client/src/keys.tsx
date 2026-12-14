// Keyboard shortcuts: one table for the keys the app answers and the sheet that lists them. A Mac
// browser takes Cmd where every other takes Ctrl.
import { useEffect, useRef } from "react";
import { useDismiss } from "@rabbit-ears/web-ui";
import { SECTIONS, sectionPath, type SectionKey } from "./sections";

export type Command = "search" | "back" | "forward" | SectionKey | "help";

const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** Where each of Mod-1 to Mod-6 goes: Movies before TV, as the macOS app numbers them. */
export const SHORTCUT_SECTIONS: [SectionKey, string][] = (
  ["home", "movies", "tv", "music", "youtube", "stations"] as const
).map((s) => [s, sectionPath(s)]);

const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement &&
  (t.isContentEditable ||
    t instanceof HTMLTextAreaElement ||
    t instanceof HTMLSelectElement ||
    (t instanceof HTMLInputElement && !["checkbox", "radio", "range", "button"].includes(t.type)));

/** The app-wide command a key press asks for; single keys never while typing. */
export function command(e: KeyboardEvent, mac = isMac()): Command | undefined {
  if (e.altKey) return;
  const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (mod && !e.shiftKey) {
    if (e.key === "f") return "search";
    if (e.key === "[") return "back";
    if (e.key === "]") return "forward";
    const n = Number(e.key);
    if (n >= 1 && n <= SHORTCUT_SECTIONS.length) return SHORTCUT_SECTIONS[n - 1][0];
    return;
  }
  if (!e.metaKey && !e.ctrlKey && e.key === "?" && !typing(e.target)) return "help";
}

/** Every shortcut, for the sheet "?" opens. */
export function shortcuts(mac = isMac()): [string, [string, string][]][] {
  const m = mac ? "⌘" : "Ctrl+";
  return [
    [
      "Anywhere",
      [
        [`${m}F`, "Search"],
        [`${m}[`, "Back"],
        [`${m}]`, "Forward"],
        ...SHORTCUT_SECTIONS.map(([key], i): [string, string] => [
          `${m}${i + 1}`,
          SECTIONS.find(([s]) => s === key)![1],
        ]),
        ["?", "Keyboard shortcuts"],
      ],
    ],
    [
      "Player",
      [
        ["Space", "Play or pause"],
        ["← →", "Skip back or ahead"],
        ["Shift ← →", "Previous or next chapter, or 30 seconds"],
        ["↑ ↓", "Volume"],
        ["F", "Full screen"],
        ["M", "Mute"],
        ["C", "Next subtitles"],
        ["Esc", "Close the player"],
      ],
    ],
  ];
}

export function HelpSheet({ close, mac }: { close: () => void; mac?: boolean }) {
  const scrim = useRef<HTMLDivElement>(null);
  const done = useRef<HTMLButtonElement>(null);
  const dismiss = useDismiss(scrim, close);
  useEffect(() => done.current?.focus(), []);
  return (
    <div className="scrim keys" ref={scrim} {...dismiss}>
      <div className="dialog keysheet" role="dialog" aria-modal="true" aria-labelledby="kt">
        <h2 id="kt">Keyboard shortcuts</h2>
        {shortcuts(mac).map(([group, rows]) => (
          <section key={group}>
            <h3>{group}</h3>
            <dl>
              {rows.map(([k, does]) => [
                <dt key={`${k}t`}>
                  <kbd>{k}</kbd>
                </dt>,
                <dd key={`${k}d`}>{does}</dd>,
              ])}
            </dl>
          </section>
        ))}
        <button className="btn s" type="button" onClick={close} ref={done}>
          Done
        </button>
      </div>
    </div>
  );
}
