import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * The instruction lists: what a song is about (style), who sings it (vocal), how it feels (mood), its genre and the
 * look of its album picture. Each list is a markdown file in the instruction folder, one item per line, which the user
 * can edit by hand or have the LLM write from the settings page. A song is made by drawing one item from each list.
 */
export const INSTRUCTION_KINDS = Object.freeze(["style", "vocal", "mood", "genre", "album"]);

export const INSTRUCTION_META = Object.freeze({
  style: Object.freeze({ label: "노래 스타일", file: "style.md", count: 20, title: "노래 스타일 (이야기와 이야기하는 방식)" }),
  vocal: Object.freeze({ label: "보컬", file: "vocal.md", count: 20, title: "보컬 (가수·목소리·음색)" }),
  mood: Object.freeze({ label: "분위기", file: "mood.md", count: 20, title: "분위기 (무드)" }),
  genre: Object.freeze({ label: "장르", file: "genre.md", count: 20, title: "장르" }),
  album: Object.freeze({ label: "앨범 화풍", file: "album.md", count: 30, title: "앨범 화풍" }),
});

export const SEASONS = Object.freeze(["spring", "summer", "autumn", "winter"]);
export const SEASON_LABELS = Object.freeze({ spring: "봄", summer: "여름", autumn: "가을", winter: "겨울" });
export const DEFAULT_SEASON_MONTHS = Object.freeze({ spring: "4-5", summer: "6-8", autumn: "9-11", winter: "12-3" });

const MAX_TEXT = 2000;

/** The genres the genre list starts with on a new install; the user's own file replaces them. */
export const DEFAULT_GENRES = Object.freeze([
  "soul ballad", "R&B ballad", "acoustic folk ballad", "jazz ballad", "bossa nova", "city pop", "neo-soul", "blues",
  "indie folk", "piano pop ballad", "soft rock ballad", "gospel-tinged ballad", "country ballad", "bedroom pop",
  "trip-hop", "dream pop", "funk and soul groove", "orchestral pop ballad", "singer-songwriter acoustic", "lo-fi hip hop",
]);

// ---------- settings ----------

/** A file name inside the instruction folder: no folders, no odd characters, always .md. */
export function safeInstructionFileName(value, fallback) {
  let name = String(value ?? "").trim().split(/[\\/]/).pop() ?? "";
  name = name.replace(/[^0-9A-Za-z가-힣ㄱ-ㅎㅏ-ㅣ _.()-]/g, "").replace(/^\.+/, "").trim();
  if (!name) return fallback;
  if (!/\.md$/i.test(name)) name = `${name}.md`;
  return name.slice(0, 80);
}

/**
 * "4-5", "12-3" (wraps over the new year), "9", "3,4" or "6-8, 12" -> the months they name. A word that is
 * not a month or a range is reported instead of being silently dropped.
 */
export function parseMonthRanges(text) {
  const months = new Set();
  const cleaned = String(text ?? "").replace(/\s*[-~–]\s*/g, "-").trim();
  if (!cleaned) return { months, error: "월을 입력해 주세요." };
  for (const token of cleaned.split(/[,\s]+/).filter(Boolean)) {
    const match = /^(\d{1,2})(?:-(\d{1,2}))?$/.exec(token);
    if (!match) return { months, error: `"${token}"은(는) 월이 아닙니다.` };
    const from = Number(match[1]);
    const to = match[2] === undefined ? from : Number(match[2]);
    if (from < 1 || from > 12 || to < 1 || to > 12) return { months, error: `월은 1부터 12까지입니다. (${token})` };
    // A range that runs backwards goes over the new year: 12-3 is December, January, February and March.
    for (let month = from; ; month = (month % 12) + 1) {
      months.add(month);
      if (month === to) break;
    }
  }
  return { months, error: "" };
}

export function seasonForMonth(month, seasonMonths = DEFAULT_SEASON_MONTHS) {
  for (const season of SEASONS) {
    const { months, error } = parseMonthRanges(seasonMonths?.[season]);
    if (!error && months.has(month)) return season;
  }
  return null;
}

/** The instruction part of the settings with every default filled in and every value made safe. */
export function normalizeInstructionSettings(input = {}) {
  const source = input && typeof input === "object" ? input : {};
  const seasons = {};
  const seasonMonths = {};
  for (const season of SEASONS) {
    seasons[season] = source.seasons?.[season] === true;
    const typed = String(source.seasonMonths?.[season] ?? "").trim().slice(0, 30);
    seasonMonths[season] = typed && !parseMonthRanges(typed).error ? typed : DEFAULT_SEASON_MONTHS[season];
  }
  const items = {};
  for (const kind of INSTRUCTION_KINDS) {
    const meta = INSTRUCTION_META[kind];
    const entry = source.items?.[kind] ?? {};
    const count = Math.floor(Number(entry.count));
    items[kind] = {
      file: safeInstructionFileName(entry.file, meta.file),
      text: String(entry.text ?? "").slice(0, MAX_TEXT),
      count: Number.isFinite(count) ? Math.min(100, Math.max(1, count)) : meta.count,
    };
  }
  return {
    seasons,
    seasonAuto: typeof source.seasonAuto === "boolean" ? source.seasonAuto : true,
    seasonMonths,
    items,
  };
}

// ---------- the random numbers ----------

/** Today's date and the time as one number: YYMMDDHHMM, so 2026-10-06 14:30 is 2610061430. */
export function makeSeed(date = new Date()) {
  const two = (value) => String(value).padStart(2, "0");
  return Number(`${two(date.getFullYear() % 100)}${two(date.getMonth() + 1)}${two(date.getDate())}${two(date.getHours())}${two(date.getMinutes())}`);
}

function hash32(value) {
  let hash = 2166136261;
  for (const char of String(value)) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** A repeatable random number generator (mulberry32) started from a seed number; each call gives [0, 1). */
export function createRandom(seed) {
  let state = hash32(seed);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function pickOne(list, random) {
  return list.length ? list[Math.min(list.length - 1, Math.floor(random() * list.length))] : undefined;
}

// ---------- the season ----------

/**
 * Auto: the season whose months contain today's month. Otherwise one of the checked seasons, drawn at random; with
 * none checked the song has no season.
 */
export function chooseSeason({ instruction, random, date = new Date() }) {
  if (instruction.seasonAuto) {
    const season = seasonForMonth(date.getMonth() + 1, instruction.seasonMonths);
    return season ? { season, label: SEASON_LABELS[season], source: "auto" } : null;
  }
  const checked = SEASONS.filter((season) => instruction.seasons[season]);
  const season = pickOne(checked, random);
  return season ? { season, label: SEASON_LABELS[season], source: "manual" } : null;
}

// ---------- the markdown files ----------

/** One item per line, as "- item", "* item" or "1. item"; headings, quotes and blank lines are skipped. */
export function parseInstructionMarkdown(text) {
  const items = [];
  for (const raw of String(text ?? "").replace(/^﻿/, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith(">") || line.startsWith("<!--")) continue;
    const item = line.replace(/^(?:[-*+]|\d+[.)])\s+/, "").trim();
    if (item && !items.some((existing) => existing.toLowerCase() === item.toLowerCase())) items.push(item);
  }
  return items;
}

export function serializeInstructionMarkdown({ title, items }) {
  return `# ${title}\n\n> 한 줄에 하나씩 "- "로 적습니다. 직접 고쳐도 되고, 설정 화면의 Generate로 다시 만들 수도 있습니다.\n\n${items.map((item) => `- ${item}`).join("\n")}\n`;
}

/** The directory path of the folder, so a caller can show it. */
export function instructionDirectory(root) {
  return path.join(root, "instruction");
}

// ---------- the service ----------

/**
 * Reads and writes the lists and draws a song from them. The lists are read when the server starts and again
 * whenever a file changed on disk, so an edit by hand is picked up by the next song.
 */
export function createInstructionService({ root, getSettings, seeds = {}, now = () => new Date() }) {
  const dir = instructionDirectory(root);
  const cache = new Map();

  async function instructionSettings() {
    return normalizeInstructionSettings((await getSettings())?.instruction);
  }

  async function fileFor(kind) {
    return (await instructionSettings()).items[kind].file;
  }

  /** The files that do not exist yet are created from the seed lists, so the feature works before anything is generated. */
  async function ensureSeeded() {
    await mkdir(dir, { recursive: true });
    const created = [];
    for (const kind of INSTRUCTION_KINDS) {
      const file = path.join(dir, await fileFor(kind));
      let exists = true;
      try {
        await stat(file);
      } catch {
        exists = false;
      }
      const seed = Array.isArray(seeds[kind]) ? seeds[kind].map((item) => String(item).trim()).filter(Boolean) : [];
      if (!exists && seed.length) {
        await writeFile(file, serializeInstructionMarkdown({ title: INSTRUCTION_META[kind].title, items: seed }), "utf8");
        created.push(kind);
      }
    }
    return created;
  }

  async function items(kind) {
    const name = await fileFor(kind);
    const file = path.join(dir, name);
    let info;
    try {
      info = await stat(file);
    } catch {
      cache.set(kind, { name, mtimeMs: -1, items: [] });
      return [];
    }
    const cached = cache.get(kind);
    if (cached && cached.name === name && cached.mtimeMs === info.mtimeMs) return cached.items;
    const parsed = parseInstructionMarkdown(await readFile(file, "utf8"));
    cache.set(kind, { name, mtimeMs: info.mtimeMs, items: parsed });
    return parsed;
  }

  async function write(kind, list, name) {
    await mkdir(dir, { recursive: true });
    const safe = safeInstructionFileName(name, INSTRUCTION_META[kind].file);
    await writeFile(path.join(dir, safe), serializeInstructionMarkdown({ title: INSTRUCTION_META[kind].title, items: list }), "utf8");
    cache.delete(kind);
    return safe;
  }

  /** What the settings page shows: each list's file and size, and the season that would be used right now. */
  async function status() {
    const instruction = await instructionSettings();
    const kinds = [];
    for (const kind of INSTRUCTION_KINDS) {
      const list = await items(kind);
      kinds.push({ kind, label: INSTRUCTION_META[kind].label, file: instruction.items[kind].file, count: list.length, preview: list.slice(0, 3) });
    }
    const date = now();
    const season = chooseSeason({ instruction: { ...instruction, seasonAuto: true }, random: () => 0, date });
    return {
      directory: dir,
      kinds,
      today: { month: date.getMonth() + 1, autoSeason: season?.season ?? null, autoSeasonLabel: season?.label ?? "" },
    };
  }

  /**
   * One song's choices: an item from each list, and the season. Null when there is nothing to build a song
   * direction from (no style, vocal or mood item), so the caller falls back to the old direction pool.
   */
  async function pickSong({ random = createRandom(makeSeed(now())), date = now() } = {}) {
    const instruction = await instructionSettings();
    const lists = {};
    for (const kind of INSTRUCTION_KINDS) lists[kind] = await items(kind);
    if (!lists.style.length && !lists.vocal.length && !lists.mood.length) return null;
    // The draw order is fixed, so the same seed always gives the same song.
    const picks = {
      style: pickOne(lists.style, random),
      vocal: pickOne(lists.vocal, random),
      mood: pickOne(lists.mood, random),
      genre: pickOne(lists.genre, random),
      album: pickOne(lists.album, random),
    };
    const season = chooseSeason({ instruction, random, date });
    return { ...picks, season: season?.season ?? null, seasonLabel: season?.label ?? "", seasonSource: season?.source ?? null };
  }

  /** Only the album look, for a picture that is made again later (the library's "new album picture"). */
  async function pickAlbum({ random = createRandom(makeSeed(now())) } = {}) {
    return pickOne(await items("album"), random);
  }

  return { dir, ensureSeeded, items, write, status, pickSong, pickAlbum, instructionSettings };
}

/** The song direction the lyric writer is given, in the same shape as the old pool's directions. */
export function composeDirection(picks, { instrumental = false } = {}) {
  const parts = [];
  if (picks.style) parts.push(picks.style);
  if (picks.seasonLabel) parts.push(`${picks.seasonLabel}에 어울리는 노래`);
  const tail = instrumental ? [picks.mood] : [picks.vocal, picks.mood];
  const feel = tail.filter(Boolean).join(", ");
  if (feel) parts.push(feel);
  return `${parts.join(". ")}.`;
}
