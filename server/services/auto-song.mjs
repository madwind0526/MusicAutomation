import { SongYueError } from "../songyue/errors.mjs";
import {
  generateLyricsAndStyles,
  neutralizeStyleLanguage,
  pickRandomDirection,
  translateLyrics,
} from "./llm.mjs";

/** The order the create page lists them in, and the order the songs are queued. */
export const SONG_LANGUAGES = Object.freeze(["ko", "en", "ja"]);

export const LANGUAGE_LABELS = Object.freeze({ ko: "한국어", en: "영어", ja: "일본어" });

/** Korean is the source language, so the boxes only ever add the others. */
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
    direction = await pickRandomDirection({ mode }, client);
  }

  report("lyrics", mode === "instrumental" ? "연주곡 구성을 만드는 중" : "가사를 만드는 중");
  const source = await generateLyricsAndStyles({ direction, mode }, client);
  report("styles", "스타일을 만드는 중");

  const baseStyle = source.styles[0]?.prompt ?? "";
  const translations = [];
  const skipped = [];

  // Instrumental has no lyrics to translate, so the language boxes only change the source song once.
  if (mode === "melody") {
    for (const language of languages) {
      if (language === "ko") continue;
      try {
        report("translate", `${LANGUAGE_LABELS[language]} 가사로 번역하는 중`);
        const translated = await translateLyrics({ title: source.title, lyrics: source.lyrics, language }, client);
        translations.push({
          language,
          title: translated.title || `${source.title} (${LANGUAGE_LABELS[language]})`,
          lyrics: translated.lyrics,
          // Same musical style, minus the word that would tell SongYUE2 to sing Korean again.
          style: neutralizeStyleLanguage(baseStyle, language),
        });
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
  const meta = { youtubeAccountIds: normalizeAccountIds(input.youtubeAccountIds), language: "ko" };
  const prepared = new Map(
    (Array.isArray(input.translations) ? input.translations : [])
      .filter((item) => item && typeof item.language === "string")
      .map((item) => [item.language, item]),
  );
  const songs = [];
  const skipped = [];

  report("song", "한국어 곡을 생성하는 중");
  songs.push({ language: "ko", title, jobId: enqueue(jobManager, { ...shared, title, lyric, style: baseStyle, mode, meta }) });

  if (mode === "melody") {
    for (const language of languages) {
      if (language === "ko") continue;
      let entry = prepared.get(language);
      if (!entry) {
        try {
          report("translate", `${LANGUAGE_LABELS[language]} 가사로 번역하는 중`);
          const translated = await translateLyrics({ title, lyrics: lyric, language }, client);
          entry = {
            language,
            title: translated.title || `${title} (${LANGUAGE_LABELS[language]})`,
            lyrics: translated.lyrics,
            style: neutralizeStyleLanguage(baseStyle, language),
          };
        } catch (error) {
          skipped.push({ language, error: messageOf(error) });
          continue;
        }
      }
      if (!String(entry.lyrics ?? "").trim()) {
        skipped.push({ language, error: `${LANGUAGE_LABELS[language]} 가사가 비어 있습니다.` });
        continue;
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
          mode,
          meta: { ...meta, language },
        }),
      });
    }
  }

  report("upload", "업로드는 각 곡이 끝나면 자동으로 진행됩니다");
  return { songs: songs.map((item) => ({ ...item, label: LANGUAGE_LABELS[item.language] })), skipped };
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

function normalizeAccountIds(input) {
  return Array.isArray(input) ? input.filter((item) => typeof item === "string" && item.trim()) : [];
}
