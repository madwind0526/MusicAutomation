import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { sidecarFileName } from "../songyue/output-path.mjs";

const BOM = "\uFEFF";

// The two sidecars hold nothing but pasteable content, so the song title has to live somewhere else.
// One small index for the whole folder beats a third file next to every song.
export const SONG_INDEX_FILE = ".songs.json";

function normalizeNewlines(text) {
  return String(text ?? "").replace(/\r\n?/g, "\n").trim();
}

/**
 * The sidecars hold nothing but the content the user asked for, because these files get pasted into
 * other tools: `-lyric.txt` is only the lyrics and `-style.txt` is only the style prompt that was
 * sent to SongYUE2. No titles, no labels, no "선택 N / 4" bookkeeping.
 */
export function buildLyricText({ lyric }) {
  return normalizeNewlines(lyric);
}

export function buildStyleText({ style }) {
  return normalizeNewlines(style);
}

export async function readSongIndex(folder) {
  try {
    const parsed = JSON.parse(await readFile(path.join(folder, SONG_INDEX_FILE), "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Writes the `-lyric.txt` and `-style.txt` files that sit next to every generated song.
 * UTF-8 with a BOM so Windows Notepad and Explorer preview show the Korean text correctly.
 */
export async function writeSongSidecars({ folder, stem, lyric, style, title }) {
  await mkdir(folder, { recursive: true });
  const lyricName = sidecarFileName(stem, "lyric");
  const styleName = sidecarFileName(stem, "style");
  const lyricPath = path.join(folder, lyricName);
  const stylePath = path.join(folder, styleName);

  await writeFile(lyricPath, BOM + buildLyricText({ lyric }) + "\n", "utf8");
  await writeFile(stylePath, BOM + buildStyleText({ style }) + "\n", "utf8");

  if (title) {
    const index = await readSongIndex(folder);
    index[stem] = { title: String(title) };
    await writeFile(path.join(folder, SONG_INDEX_FILE), JSON.stringify(index, null, 2), "utf8");
  }

  return { lyricName, lyricPath, styleName, stylePath };
}
