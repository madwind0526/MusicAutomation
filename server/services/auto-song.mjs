import { randomUUID } from "node:crypto";

import { SongYueError } from "../songyue/errors.mjs";
import { pickDirection } from "./direction-pool.mjs";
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
export const SONG_LANGUAGES = Object.freeze(["ko", "en", "ja", "inst"]);

export const LANGUAGE_LABELS = Object.freeze({ ko: "한국어", en: "영어", ja: "일본어", inst: "악기만" });

/** Korean is the source track, so the boxes only ever add the others. */
function normalizeLanguages(input) {
  const raw = Array.isArray(input) ? input : input === undefined ? ["ko"] : [input];
  const selected = SONG_LANGUAGES.filter((language) => raw.includes(language));
  return ["ko", ...selected.filter((language) => language !== "ko")];
}

function messageOf(error) {
  return error instanceof SongYueError ? error.message : String(error?.message ?? error);
}

/**
 * Step 1: everything that produces text. A typed direction is the topic, an empty one means the LLM
 * invents it. Returns the Korean song plus a translation per checked language, and enqueues nothing,
 * so the page can show the result in the form before any audio is rendered.
 */
export async function prepareSong(input = {}, { client, onStep } = {}) {
  const mode = input.mode === "instrumental" ? "instrumental" : "melody";
  const languages = normalizeLanguages(input.languages);
  const report = (step, detail = "") => onStep?.({ step, detail });
  const typed = String(input.direction ?? "").trim();

  let direction = typed;
  if (!direction) {
    report("topic", "주제를 고르는 중");
    direction = pickDirection({ mode });
  }

  report("lyrics", mode === "instrumental" ? "연주곡 구성을 만드는 중" : "가사를 만드는 중");
  const source = await generateLyricsAndStyles({ direction, mode }, client);
  report("styles", "스타일을 만드는 중");

  const baseStyle = source.styles[0]?.prompt ?? "";
  const translations = [];
  const skipped = [];

  // A song that is already instrumental has no lyrics to translate and no vocal-free version to add,
  // so the extra boxes only apply to a song with vocals.
  if (mode === "melody") {
    for (const language of languages) {
      if (language === "ko") continue;
      try {
        report("translate", language === "inst" ? "악기만 버전을 준비하는 중" : `${LANGUAGE_LABELS[language]} 가사로 번역하는 중`);
        translations.push(await buildExtraTrack({ language, direction, title: source.title, lyrics: source.lyrics, baseStyle }, client));
      } catch (error) {
        // One failed translation must not discard the text that already succeeded.
        skipped.push({ language, error: messageOf(error) });
      }
    }
  }

  return {
    direction,
    directionPicked: !typed,
    title: source.title,
    lyrics: source.lyrics,
    mode,
    styles: source.styles,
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
export async function queueSong(input = {}, { client, jobManager, onStep } = {}) {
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
  const prepared = new Map(
    (Array.isArray(input.translations) ? input.translations : [])
      .filter((item) => item && typeof item.language === "string")
      .map((item) => [item.language, item]),
  );
  const songs = [];
  const skipped = [];

  // One album picture for the whole set: the Korean, English, Japanese and instrumental songs of this
  // batch all wear the same picture, planned from the English lyric so the scene is drawn from English
  // words. This object is shared by reference by every job of the set; the Korean job is queued before
  // the English translation exists, so the English text is filled in here as soon as it is known and is
  // read when the picture is made, minutes after the song started.
  const cover = { group: randomUUID(), title, lyrics: lyric, style: baseStyle };
  // "Make only": the songs are generated and kept, and uploaded later from the job card if wanted.
  const holdUpload = input.upload === false ? { noUpload: true } : {};

  report("song", "한국어 곡을 생성하는 중");
  songs.push({ language: "ko", title, jobId: enqueue(jobManager, { ...shared, title, lyric, style: baseStyle, mode, meta: { language: "ko", cover, ...holdUpload } }) });

  if (mode === "melody") {
    for (const language of languages) {
      if (language === "ko") continue;
      let entry = prepared.get(language);
      if (!entry) {
        try {
          report("translate", language === "inst" ? "악기만 버전을 만드는 중" : `${LANGUAGE_LABELS[language]} 가사로 번역하는 중`);
          entry = await buildExtraTrack({ language, direction, title, lyrics: lyric, baseStyle }, client);
        } catch (error) {
          skipped.push({ language, error: messageOf(error) });
          continue;
        }
      }
      if (!String(entry.lyrics ?? "").trim()) {
        skipped.push({ language, error: `${LANGUAGE_LABELS[language]} 가사가 비어 있습니다.` });
        continue;
      }
      if (language === "en") {
        cover.title = entry.title || cover.title;
        cover.lyrics = entry.lyrics;
      }
      report("song", `${LANGUAGE_LABELS[language]} 곡을 생성하는 중`);
      songs.push({
        language,
        title: entry.title,
        jobId: enqueue(jobManager, {
          ...shared,
          title: entry.title,
          lyric: entry.lyrics,
          style: entry.style || neutralizeStyleLanguage(baseStyle, language),
          // The vocal-free track is an instrumental job even though the song it came from has vocals;
          // the job's mode also decides that its upload description carries no lyrics.
          mode: language === "inst" ? "instrumental" : mode,
          meta: { language, cover, ...holdUpload },
        }),
      });
    }
  }

  report("upload", "업로드는 각 곡이 끝나면 자동으로 진행됩니다");
  return { songs: songs.map((item) => ({ ...item, label: LANGUAGE_LABELS[item.language] })), skipped };
}

/**
 * One extra track next to the Korean song. English and Japanese translate the finished lyrics and
 * keep the musical style. The vocal-free track cannot reuse that style - it describes a singer - so it
 * is written from the original direction by the same instrumental pipeline the instrumental mode uses.
 */
async function buildExtraTrack({ language, direction, title, lyrics, baseStyle }, client) {
  if (language === "inst") {
    const instrumental = await generateLyricsAndStyles({ direction, mode: "instrumental" }, client);
    return {
      language,
      title: instrumental.title,
      lyrics: instrumental.lyrics,
      style: instrumental.styles[0]?.prompt ?? "",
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
    count: clampCount(input.count),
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
