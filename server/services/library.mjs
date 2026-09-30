import { readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { parseStem } from "../songyue/output-path.mjs";
import { readSongIndex, SONG_INDEX_FILE } from "../songyue/sidecar.mjs";

const AUDIO_EXTENSIONS = new Set(["mp4", "mp3", "wav", "m4a", "aac", "flac", "ogg"]);
const SIDECAR_KINDS = new Set(["lyric", "style"]);
// A library id is always the YYMMDD-serial stem, so anything else can be rejected before it is
// ever joined onto a path.
const SAFE_ID = /^\d{6}-\d+$/;

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function isAudioFile(name) {
  const extension = path.extname(name).slice(1).toLowerCase();
  return AUDIO_EXTENSIONS.has(extension);
}

/**
 * The library is derived from the output folder rather than from the in-memory job list, so songs
 * survive a restart and anything dropped in the folder by hand still shows up.
 */
export async function readLibrary({ outputRoot, fs = { readdir, readFile, stat } } = {}) {
  let entries;
  try {
    entries = await fs.readdir(outputRoot, { withFileTypes: true });
  } catch {
    return { outputRoot, songs: [] };
  }

  const titles = await readSongIndex(outputRoot);
  const files = entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
  const stems = new Map();
  for (const name of files) {
    const parsed = parseStem(name);
    if (!parsed) continue;
    const key = `${parsed.dateStamp}-${parsed.serial}`;
    const entry = stems.get(key) ?? { ...parsed, key, audio: null, sidecars: {} };
    if (isAudioFile(name) && !entry.audio) entry.audio = name;
    else if (SIDECAR_KINDS.has(parsed.kind)) entry.sidecars[parsed.kind] = name;
    stems.set(key, entry);
  }

  const songs = [];
  for (const entry of stems.values()) {
    if (!entry.audio) continue;
    const lyricsFile = entry.sidecars.lyric;
    const styleFile = entry.sidecars.style;
    const [lyrics, styleText] = await Promise.all([
      readSidecar(outputRoot, lyricsFile, fs),
      readSidecar(outputRoot, styleFile, fs),
    ]);
    const filePath = path.join(outputRoot, entry.audio);
    let modifiedAt = null;
    let size = null;
    try {
      const info = await fs.stat(filePath);
      modifiedAt = info.mtime.toISOString();
      size = info.size;
    } catch {
      // A file that vanished between readdir and stat is simply skipped below.
    }

    songs.push({
      id: entry.key,
      stem: entry.key,
      fileName: entry.audio,
      path: filePath,
      format: path.extname(entry.audio).slice(1).toLowerCase(),
      title: String(titles[entry.key]?.title ?? "").trim() || entry.key,
      lyrics,
      style: styleText,
      dateStamp: entry.dateStamp,
      serial: entry.serial,
      modifiedAt,
      size,
    });
  }

  // Newest first, so the song that was just generated is at the top of the grid.
  songs.sort((a, b) => b.stem.localeCompare(a.stem, undefined, { numeric: true }));
  return { outputRoot, songs };
}

async function readSidecar(folder, name, fs) {
  if (!name) return "";
  try {
    return stripBom(await fs.readFile(path.join(folder, name), "utf8")).trim();
  } catch {
    return "";
  }
}

/**
 * Removes a song from the library: the audio file, both sidecars, and the title index entry.
 * Returns the file names that were actually removed so the UI can report them.
 */
export async function deleteLibrarySong({ id, outputRoot, fs = { readdir, readFile, stat, unlink, writeFile } } = {}) {
  if (!SAFE_ID.test(String(id ?? ""))) return null;

  let entries;
  try {
    entries = await fs.readdir(outputRoot, { withFileTypes: true });
  } catch {
    return null;
  }

  const wanted = new Set();
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const parsed = parseStem(entry.name);
    if (!parsed) continue;
    if (`${parsed.dateStamp}-${parsed.serial}` !== id) continue;
    if (isAudioFile(entry.name) || SIDECAR_KINDS.has(parsed.kind)) wanted.add(entry.name);
  }
  if (wanted.size === 0) return null;

  const removed = [];
  for (const name of wanted) {
    const target = path.join(outputRoot, name);
    // Belt and braces: the names come from readdir of outputRoot, but never unlink outside it.
    if (path.dirname(path.resolve(target)) !== path.resolve(outputRoot)) continue;
    try {
      await fs.unlink(target);
      removed.push(name);
    } catch {
      // A file that is already gone is not a failure for the caller.
    }
  }
  if (removed.length === 0) return null;

  const index = await readSongIndex(outputRoot);
  if (index[id]) {
    delete index[id];
    const remaining = Object.keys(index).length;
    if (remaining === 0) {
      try {
        await fs.unlink(path.join(outputRoot, SONG_INDEX_FILE));
      } catch {
        // Already gone.
      }
    } else {
      await fs.writeFile(path.join(outputRoot, SONG_INDEX_FILE), JSON.stringify(index, null, 2), "utf8");
    }
  }

  return { id, removed };
}
