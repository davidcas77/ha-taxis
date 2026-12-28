// The press a button or remote reports, in words. An unknown spelling is null,
// and is then quoted as it is.
export type Press = "once" | "twice" | "thrice" | "long" | "hold" | "release";

export const PRESS_VERB: Record<Press, string> = {
  once: "is pressed once",
  twice: "is pressed twice",
  thrice: "is pressed three times",
  long: "is long-pressed",
  hold: "is held",
  release: "is released",
};
export const PRESS_NOUN: Record<Press, string> = {
  once: "a single press",
  twice: "a double press",
  thrice: "a triple press",
  long: "a long press",
  hold: "a hold",
  release: "a release",
};

const SPELLINGS: Record<Press, string[]> = {
  once: ["single", "single_press", "single_click", "press", "pressed", "click", "short", "short_press", "short_release", "initial_press"],
  twice: ["double", "double_press", "double_click"],
  thrice: ["triple", "triple_press", "triple_click"],
  long: ["long", "long_press", "long_click"],
  hold: ["hold", "held"],
  release: ["release", "released", "long_release"],
};
const BY_SPELLING = new Map(Object.entries(SPELLINGS).flatMap(([press, list]) => list.map((spelling) => [spelling, press as Press] as const)));
const WHICH = /^(?:button_)?(\d{1,2}|left|right|both|top|bottom)_(.+)$/;

export const buttonOf = (which: string) => (/^\d+$/.test(which) ? `button ${which} of ` : `the ${which} button of `);

// "1_single" and "left_double" also say which button.
export function pressOf(value: string): { press: Press; which: string | null } | null {
  const plain = value
    .toLowerCase()
    .replaceAll(/[ -]/g, "_")
    .replace(/^remote_/, "")
    .replace(/^button_(?!\d)/, "");
  const known = BY_SPELLING.get(plain);
  if (known) return { press: known, which: null };
  const match = WHICH.exec(plain);
  // "4_click" could be four clicks: it stays as it is written.
  if (!match || match[2] === "click") return null;
  const press = BY_SPELLING.get(match[2]);
  return press ? { press, which: match[1] } : null;
}
