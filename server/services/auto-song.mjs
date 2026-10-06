import { randomUUID } from "node:crypto";

import { SongYueError } from "../songyue/errors.mjs";
import { pickDirection } from "./direction-pool.mjs";
import { composeDirection, createRandom, makeSeed } from "./instruction.mjs";
import {
  generateLyricsAndStyles,
  neutralizeStyleLanguage,
  translateLyrics,
} from "./llm.mjs";

/**
 * The tracks the create page can render, in the order they are listed and queued. "inst" is not a
 * language: it is a vocal-free version of the song, but it sits in the same list because it is
 * checked, generated and uploaded to its own channel exactly like a language is.
 */
export const SONG_LANGUAGES = Object.freeze(["ko", "en", "ja", "zh", "inst"]);

export const LANGUAGE_LABELS = Object.freeze({ ko: "한국어", en: "영어", ja: "일본어", zh: "중국어", inst: "악기만" });

/**
 * The tracks to render, in the fixed track order. Every box is optional, Korean included: a song is always
 * written in Korean (the English and Japanese tracks are translated from it), but its Korean track is only
 * rendered when Korean is checked. Nothing checked falls back to Korean so a request never renders nothing.
 */
function normalizeLanguages(input) {
  const raw = Array.isArray(input) ? input : input === undefined ? ["ko"] : [input];
  const selected = SONG_LANGUAGES.filter((language) => raw.includes(language));
  return selected.length ? selected : ["ko"];
}

const DEFAULT_SHORT_PERCENT = 30;

/**
 * Whether this song is written short (about 2:30). "mixed" makes that share of the songs short, so a few short
 * pieces sit among the full-length ones. Only sung songs have a length to choose; an instrumental keeps SongYUE2's template.
 */
function wantShort(input, mode, random = Math.random) {
  if (mode !== "melody") return false;
  if (input.length === "short") return true;
  if (input.length !== "mixed") return false;
  const percent = Number.isFinite(Number(input.shortPercent)) ? Math.min(100, Math.max(0, Number(input.shortPercent))) : DEFAULT_SHORT_PERCENT;
  return random() * 100 < percent;
}

/** A genre from the instruction lists fixes the style: one style prompt in that genre instead of five alternatives. */
function genreOptions(picks) {
  return picks?.genre ? { genre: picks.genre, styleCount: 1 } : {};
}

const PICK_FIELDS = ["style", "vocal", "mood", "genre", "album", "season", "seasonLabel", "seasonSource"];

/** The choices the browser sends back for the song on screen: known text fields only, each of a sane length. */
function sanitizePicks(raw) {
  if (!raw || typeof raw !== "object") return null;
  const picks = {};
  for (const field of PICK_FIELDS) {
    const value = typeof raw[field] === "string" ? raw[field].trim().slice(0, 300) : "";
    if (value) picks[field] = value;
  }
  return Object.keys(picks).length ? picks : null;
}

function messageOf(error) {
  return error instanceof SongYueError ? error.message : String(error?.message ?? error);
}

/**
 * SongYUE2 is sent one style per song, but the model is asked for STYLE_COUNT of them. Always taking the
 * first answer is what made whole batches lean on one genre, so the candidate is drawn at random instead.
 */
export function pickStyleIndex(length, random = Math.random) {
  if (!Number.isFinite(length) || length <= 0) return -1;
  return Math.min(length - 1, Math.floor(random() * length));
}

function pickStylePrompt(styles, random) {
  const index = pickStyleIndex(styles?.length ?? 0, random);
  return index < 0 ? "" : (styles[index]?.prompt ?? "");
}

/**
 * Step 1: everything that produces text. A typed direction is the topic, an empty one means the LLM
 * invents it. Returns the Korean song plus a translation per checked language, and enqueues nothing,
 * so the page can show the result in the form before any audio is rendered.
 */
export async function prepareSong(input = {}, { client, onStep, instruction } = {}) {
  const mode = input.mode === "instrumental" ? "instrumental" : "melody";
  const languages = normalizeLanguages(input.languages);
  const report = (step, detail = "") => onStep?.({ step, detail });
  const typed = String(input.direction ?? "").trim();

  let direction = typed;
  let picks = null;
  if (!direction) {
    report("topic", "주제를 고르는 중");
    // The instruction lists (style, vocal, mood, genre, season, album look) decide the song when they hold
    // anything; the old phrase pool is what is left when they do not.
    picks = instruction ? await instruction.pickSong() : null;
    direction = picks ? composeDirection(picks, { instrumental: mode === "instrumental" }) : pickDirection({ mode });
  }

  report("lyrics", mode === "instrumental" ? "연주곡 구성을 만드는 중" : "가사를 만드는 중");
  const short = wantShort(input, mode);
  const source = await generateLyricsAndStyles({ direction, mode, length: short ? "short" : "normal", ...(mode === "instrumental" ? {} : genreOptions(picks)) }, client);
  report("styles", "스타일을 만드는 중");

  const selectedStyleIndex = pickStyleIndex(source.styles.length);
  const baseStyle = source.styles[selectedStyleIndex]?.prompt ?? "";
  const translations = [];
  const skipped = [];

  // A song that is already instrumental has no lyrics to translate and no vocal-free version to add,
  // so the extra boxes only apply to a song with vocals.
  if (mode === "melody") {
    for (const language of languages) {
      if (language === "ko") continue;
      try {
        report("translate", language === "inst" ? "악기만 버전을 준비하는 중" : `${LANGUAGE_LABELS[language]} 가사로 번역하는 중`);
        translations.push(await buildExtraTrack({ language, direction, title: source.title, lyrics: source.lyrics, baseStyle, picks }, client));
      } catch (error) {
        // One failed translation must not discard the text that already succeeded.
        skipped.push({ language, error: messageOf(error) });
      }
    }
  }

  return {
    direction,
    directionPicked: !typed,
    // What the lists gave this song (null when the old pool was used); the browser sends it back with the queue request.
    picks,
    // True when the lyric was written for a short song (about 2:30).
    short,
    title: source.title,
    lyrics: source.lyrics,
    mode,
    styles: source.styles,
    selectedStyleIndex,
    baseStyle,
    languages: mode === "instrumental" ? ["ko"] : languages,
    translations,
    skipped,
  };
}

/**
 * Step 2: render every prepared language as its own song and let each job upload on completion.
 * Translations already produced by prepareSong are reused; anything missing is translated here so
 * the manual "AI 가사 만들기" path also gets English and Japanese.
 */
export async function queueSong(input = {}, { client, jobManager, onStep, instruction } = {}) {
  const mode = input.mode === "instrumental" ? "instrumental" : "melody";
  const languages = normalizeLanguages(input.languages);
  const report = (step, detail = "") => onStep?.({ step, detail });
  const title = String(input.title ?? "").trim();
  const lyric = String(input.lyrics ?? "").trim();
  const baseStyle = String(input.baseStyle ?? input.style ?? "").trim();

  if (!title) throw new SongYueError("노래 제목이 필요합니다.", { code: "TITLE_REQUIRED", status: 400 });
  if (!baseStyle) throw new SongYueError("스타일이 아직 준비되지 않았습니다.", { code: "STYLE_REQUIRED", status: 400 });
  if (mode === "melody" && !lyric) {
    throw new SongYueError("가사가 아직 준비되지 않았습니다.", { code: "LYRICS_REQUIRED", status: 400 });
  }

  const shared = pickSharedSettings(input);
  const direction = String(input.direction ?? "").trim() || title;
  // The form's translations belong to the song that is on screen; every song after it is written from scratch.
  const prepared = new Map(
    (Array.isArray(input.translations) ? input.translations : [])
      .filter((item) => item && typeof item.language === "string")
      .map((item) => [item.language, item]),
  );
  // "만들 곡 수" is a number of different songs, not a number of renders of one song: every song gets its
  // own lyrics and its own style, and SongYUE2 renders each of them once.
  const songCount = clampCount(input.count);
  // A topic the app picked itself is not a topic the user cares about, so every further song gets its own
  // random one; a typed direction is kept for all of them, written out differently each time.
  const randomDirection = input.randomDirection === true;
  // The song on screen was drawn from the instruction lists when the browser sends its choices back. The songs
  // after it are drawn the same way, from one generator started from today's date and time.
  const firstPicks = instruction ? sanitizePicks(input.picks) : null;
  const random = firstPicks ? createRandom(makeSeed()) : null;
  const songs = [];
  const skipped = [];
  // "Make only": the songs are generated and kept, and uploaded later from the job card if wanted.
  const holdUpload = input.upload === false ? { noUpload: true } : {};

  for (let index = 0; index < songCount; index += 1) {
    let written;
    let songDirection = direction;
    let songPicks = null;
    try {
      if (index === 0) songPicks = firstPicks;
      else if (random) songPicks = await instruction.pickSong({ random });
      if (index > 0) {
        if (songPicks) songDirection = composeDirection(songPicks, { instrumental: mode === "instrumental" });
        else if (randomDirection) songDirection = pickDirection({ mode });
      }
      written = await writeSongText({ direction: songDirection, mode, index, form: { title, lyrics: lyric, baseStyle }, report, client, picks: songPicks, short: index > 0 && wantShort(input, mode) });
    } catch (error) {
      // One song that cannot be written must not throw away the songs already queued.
      skipped.push({ song: index + 1, error: messageOf(error) });
      continue;
    }

    // One album picture per song: the Korean, English, Japanese and instrumental tracks of this song all
    // wear the same picture, planned from the English lyric so the scene is drawn from English words. This
    // object is shared by reference by every job of the song; the Korean job is queued before the English
    // translation exists, so the English text is filled in here as soon as it is known and is read when the
    // picture is made, minutes after the song started.
    // artStyle is the album look the lists gave this song; without one the look follows the picture's seed.
    const cover = { group: randomUUID(), title: written.title, lyrics: written.lyrics, style: written.baseStyle, ...(songPicks?.album ? { artStyle: songPicks.album } : {}) };

    // An instrumental piece has no tracks to choose from, so it is always rendered; a sung song renders its
    // Korean track only when Korean is checked.
    if (mode === "instrumental" || languages.includes("ko")) {
      report("song", index > 0 ? `${index + 1}번째 한국어 곡을 생성하는 중` : "한국어 곡을 생성하는 중");
      songs.push({ language: "ko", title: written.title, jobId: enqueue(jobManager, { ...shared, title: written.title, lyric: written.lyrics, style: written.baseStyle, mode, meta: { language: "ko", cover, ...holdUpload } }) });
    }

    if (mode === "melody") {
      for (const language of languages) {
        if (language === "ko") continue;
        let entry = index === 0 ? prepared.get(language) : undefined;
        if (!entry) {
          try {
            report("translate", language === "inst" ? "악기만 버전을 만드는 중" : `${LANGUAGE_LABELS[language]} 가사로 번역하는 중`);
            entry = await buildExtraTrack({ language, direction: songDirection, title: written.title, lyrics: written.lyrics, baseStyle: written.baseStyle, picks: songPicks }, client);
          } catch (error) {
            skipped.push({ song: index + 1, language, error: messageOf(error) });
            continue;
          }
        }
        if (!String(entry.lyrics ?? "").trim()) {
          skipped.push({ song: index + 1, language, error: `${LANGUAGE_LABELS[language]} 가사가 비어 있습니다.` });
          continue;
        }
        if (language === "en") {
          cover.title = entry.title || cover.title;
          cover.lyrics = entry.lyrics;
        }
        report("song", index > 0 ? `${index + 1}번째 ${LANGUAGE_LABELS[language]} 곡을 생성하는 중` : `${LANGUAGE_LABELS[language]} 곡을 생성하는 중`);
        songs.push({
          language,
          title: entry.title,
          jobId: enqueue(jobManager, {
            ...shared,
            title: entry.title,
            lyric: entry.lyrics,
            style: entry.style || neutralizeStyleLanguage(written.baseStyle, language),
            // The vocal-free track is an instrumental job even though the song it came from has vocals;
            // the job's mode also decides that its upload description carries no lyrics.
            mode: language === "inst" ? "instrumental" : mode,
            meta: { language, cover, ...holdUpload },
          }),
        });
      }
    }
  }

  report("upload", "업로드는 각 곡이 끝나면 자동으로 진행됩니다");
  return { songs: songs.map((item) => ({ ...item, label: LANGUAGE_LABELS[item.language] })), skipped };
}

/**
 * The text of one song. The first song is the one the form already holds, so a hand-written lyric and a
 * hand-picked style are used exactly as they are; every song after it is written fresh from the same
 * direction, which is what makes "만들 곡 수" a number of different songs.
 */
async function writeSongText({ direction, mode, index, form, report, client, picks, short = false }) {
  if (index === 0) return { title: form.title, lyrics: form.lyrics, baseStyle: form.baseStyle };
  report("lyrics", mode === "instrumental" ? `${index + 1}번째 연주곡 구성을 만드는 중` : `${index + 1}번째 ${short ? "짧은 곡 " : ""}가사를 만드는 중`);
  const written = await generateLyricsAndStyles({ direction, mode, length: short ? "short" : "normal", ...(mode === "instrumental" ? {} : genreOptions(picks)) }, client);
  const style = pickStylePrompt(written.styles);
  const incomplete = !String(written.title ?? "").trim() || !style || (mode === "melody" && !String(written.lyrics ?? "").trim());
  if (incomplete) throw new SongYueError("가사나 스타일을 만들지 못했습니다.", { code: "TEXT_INCOMPLETE", status: 502 });
  return { title: written.title, lyrics: written.lyrics, baseStyle: style };
}

/**
 * One extra track next to the Korean song. English and Japanese translate the finished lyrics and
 * keep the musical style. The vocal-free track cannot reuse that style - it describes a singer - so it
 * is written from the original direction by the same instrumental pipeline the instrumental mode uses.
 */
async function buildExtraTrack({ language, direction, title, lyrics, baseStyle, picks }, client) {
  if (language === "inst") {
    // The picked genre belongs to the sung song. An instrumental in the same genre kept one repeating figure
    // (a Celtic 6/8 pulse), so the instrumental chooses its own genre from the scene and the feeling.
    const instrumental = await generateLyricsAndStyles({ direction, mode: "instrumental" }, client);
    return {
      language,
      title: instrumental.title,
      lyrics: instrumental.lyrics,
      style: pickStylePrompt(instrumental.styles),
    };
  }
  const translated = await translateLyrics({ title, lyrics, language }, client);
  return {
    language,
    title: translated.title || `${title} (${LANGUAGE_LABELS[language]})`,
    lyrics: translated.lyrics,
    // Same musical style, minus the word that would tell SongYUE2 to sing Korean again.
    style: neutralizeStyleLanguage(baseStyle, language),
  };
}

function enqueue(jobManager, request) {
  return jobManager.enqueue(request).id;
}

function pickSharedSettings(input) {
  return {
    // Every job renders one song: "만들 곡 수" is a number of different songs, each queued as its own job.
    count: 1,
    loraEnabled: Boolean(input.useLora),
    loraName: String(input.loraName ?? "").trim() || undefined,
    loraStrength: Number.isFinite(Number(input.loraStrength)) ? Number(input.loraStrength) : 0.7,
    // Only instrumental songs read this: the one LoRA chosen for them, kept apart from the ordinary LoRA fields.
    instrumentalLora: input.instrumentalLora,
    aiPolish: input.refine !== false,
    postprocess: input.postProcess !== false,
    postprocessPreset: String(input.postProcessPreset ?? "mastering-1"),
    outputFormat: input.outputFormat ?? "mp4",
    outputRoot: String(input.outputRoot ?? "").trim() || undefined,
  };
}

function clampCount(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 1;
  return Math.min(100, Math.max(1, Math.floor(number)));
}
