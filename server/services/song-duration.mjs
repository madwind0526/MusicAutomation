import { spawn } from "node:child_process";

// Keyed by path + size + mtime, so a rebuilt file (new album picture, regenerated song) is measured again.
const cache = new Map();

/** Reads "Duration: 00:03:21.45" from the text ffmpeg prints for `-i file`; returns seconds or null. */
export function parseDuration(text) {
  const match = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(String(text));
  if (!match) return null;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

function probe(file, ffmpeg, spawnImpl) {
  return new Promise((resolve) => {
    // ffmpeg exits non-zero without an output file, but it still prints the duration first.
    const child = spawnImpl(ffmpeg, ["-hide_banner", "-i", file], { windowsHide: true });
    let output = "";
    child.stderr?.on("data", (chunk) => { output += chunk; });
    child.once("error", () => resolve(null));
    child.once("close", () => resolve(parseDuration(output)));
  });
}

/**
 * Adds durationSec (seconds, or null when it cannot be read) to every song.
 * Four ffmpeg processes at a time: a big library must not start hundreds at once.
 */
export async function withDurations(songs, { ffmpeg = "ffmpeg", spawnImpl = spawn, limit = 4 } = {}) {
  const result = new Array(songs.length);
  let next = 0;
  async function worker() {
    while (next < songs.length) {
      const index = next++;
      const song = songs[index];
      const key = `${song.path}|${song.size}|${song.modifiedAt}`;
      if (!cache.has(key)) cache.set(key, await probe(song.path, ffmpeg, spawnImpl));
      result[index] = { ...song, durationSec: cache.get(key) };
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, songs.length) }, worker));
  return result;
}
