/** The library kinds that have a section of their own in the top navigation. */
export const SECTION_KINDS = ["movies", "tv", "music", "youtube"];

/** The top navigation's sections, in order: path segment and label. */
export const SECTIONS = [
  ["home", "Home"],
  ["tv", "TV"],
  ["movies", "Movies"],
  ["music", "Music"],
  ["youtube", "YouTube"],
  ["stations", "Stations"],
] as const;

export type SectionKey = (typeof SECTIONS)[number][0];

export const sectionPath = (s: SectionKey) => (s === "home" ? "/" : `/${s}`);
