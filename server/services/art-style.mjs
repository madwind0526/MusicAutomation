import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** What an album picture looks like when no art style was drawn: the look every picture used to have. */
export const DEFAULT_ART_STYLE = "cinematic painterly illustration";

const ART_STYLES_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "data", "art-styles.json");

let cached = null;

/** The art styles listed in data/art-styles.json; a missing or broken file leaves just the default look. */
export function readArtStyles(file = ART_STYLES_FILE) {
  if (file === ART_STYLES_FILE && cached) return cached;
  let styles = [];
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8").replace(/^﻿/, ""));
    styles = (Array.isArray(parsed) ? parsed : []).map((item) => String(item ?? "").trim()).filter(Boolean);
  } catch {
    styles = [];
  }
  if (!styles.length) styles = [DEFAULT_ART_STYLE];
  if (file === ART_STYLES_FILE) cached = Object.freeze(styles);
  return styles;
}

/**
 * One art style for one song. The choice follows the picture's seed, which is stable for a song (all its
 * tracks share the picture, so they share the look) and different from song to song, while a fresh picture
 * asked for from the library gets a new seed and therefore a new look.
 */
export function pickArtStyle(seed, styles = readArtStyles()) {
  const number = Number(seed);
  if (!Number.isFinite(number)) return styles[0] ?? DEFAULT_ART_STYLE;
  return styles[Math.abs(Math.trunc(number)) % styles.length] ?? DEFAULT_ART_STYLE;
}
