import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdir, readdir } from "node:fs/promises";

/** Songs are written straight into the output folder as YYMMDD-{serial}, not into a date subfolder. */
export function fileDateStamp(date = new Date()) {
  const year = String(date.getFullYear()).slice(-2);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}${month}${day}`;
}

/**
 * Default output folder is this project's own `output` directory.
 * Derived from this module's own location rather than process.cwd() so a job started from any
 * working directory still lands in the same place.
 */
export function defaultOutputRoot() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "output");
}

/** Stems the library can read, e.g. 260929-1, 260929-1-lyric, 260929-1-style. */
const STEM_PATTERN = /^(\d{6})-(\d+)(?:-(lyric|style|info))?$/;

/**
 * Serial is per-day and counts every generated song, not just the ones of the currently selected
 * format - generating wav and mp4 on the same day must not hand out the same number twice.
 */
export function nextSerialFromNames(names) {
  let highest = 0;
  for (const name of names) {
    const match = STEM_PATTERN.exec(stripExtension(name));
    if (!match) continue;
    if (match[3]) continue;
    highest = Math.max(highest, Number.parseInt(match[2], 10));
  }
  return highest + 1;
}

function stripExtension(name) {
  return name.replace(/\.[^.]+$/, "");
}

export function outputStem(dateStamp, serial) {
  return `${dateStamp}-${serial}`;
}

export function songFileName(stem, outputFormat) {
  return `${stem}.${outputFormat}`;
}

/** Sidecar names written next to every song. The dash keeps them sortable next to the audio file. */
export function sidecarFileName(stem, kind) {
  return `${stem}-${kind}.txt`;
}

export function parseStem(name) {
  const base = stripExtension(name);
  const match = STEM_PATTERN.exec(base);
  if (!match) return null;
  return { dateStamp: match[1], serial: Number.parseInt(match[2], 10), kind: match[3] ?? null };
}

export async function allocateOutputPath({
  outputRoot,
  outputFormat,
  date = new Date(),
  fs = { mkdir, readdir },
} = {}) {
  const root = outputRoot ?? defaultOutputRoot();
  await fs.mkdir(root, { recursive: true });
  const names = await fs.readdir(root);
  const dateStamp = fileDateStamp(date);
  const serial = nextSerialFromNames(names);
  const stem = outputStem(dateStamp, serial);
  const fileName = songFileName(stem, outputFormat);
  return { root, folder: root, dateStamp, serial, stem, fileName, path: path.join(root, fileName) };
}
