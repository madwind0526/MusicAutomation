import assert from "node:assert/strict";
import test from "node:test";

import { LANGUAGE_LABELS, prepareSong, queueSong, SONG_LANGUAGES } from "./auto-song.mjs";

const STYLE = {
  id: "style-1",
  genre: "Korean acoustic ballad",
  name: "Quiet Window",
  prompt: "Style: Korean acoustic ballad with warm vocals, Vocals are intimate and natural, Tempo slow, Mood: nostalgic",
};

const LYRICS = `[Verse 1]\n창밖에 비가 온다\n\n[Chorus]\n아직 잠들지 못한 밤`;

const EN_LYRICS = `[Verse 1]\nRain falls past the window\n\n[Chorus]\nA night that will not sleep`;

const JA_LYRICS = `[Verse 1]\n窓の外で雨が降る\n\n[Chorus]\n眠れない夜のまま`;

/** A fake LLM that answers each prompt shape in turn, so the pipeline can run without a model. */
function scriptedClient({ directions = [], translations = {} } = {}) {
  const log = [];
  return {
    log,
    async complete(system, user) {
      log.push({ system, user });
      if (system.includes("invent fresh Korean song ideas")) {
        const direction = directions.shift();
        if (!direction) throw new Error("no direction left");
        return JSON.stringify({ direction });
      }
      if (system.includes("translate Korean song lyrics")) {
        const language = /into English/.test(user) ? "en" : "ja";
        const answer = translations[language];
        if (answer instanceof Error) throw answer;
        if (!answer) throw new Error(`no ${language} translation`);
        return JSON.stringify(answer);
      }
      if (system.includes("music producer")) return JSON.stringify({ styles: [STYLE] });
      if (user.includes("Design an instrumental piece")) {
        return JSON.stringify({ title: "새벽비", instrumentalPrompt: "Fingerstyle guitar and felt piano" });
      }
      return JSON.stringify({ title: "새벽 4시", lyrics: LYRICS });
    },
  };
}

function stubJobManager() {
  const enqueued = [];
  return {
    enqueued,
    enqueue(request) {
      const job = { id: `job-${enqueued.length + 1}`, request };
      enqueued.push(job);
      return job;
    },
  };
}

const PREPARE = { mode: "melody", languages: ["ko"] };

const QUEUE = {
  title: "새벽 4시",
  lyrics: LYRICS,
  baseStyle: STYLE.prompt,
  mode: "melody",
  languages: ["ko"],
  translations: [],
  useLora: false,
  loraName: "",
  loraStrength: 0.7,
  refine: true,
  postProcess: true,
  postProcessPreset: "mastering-1",
  outputFormat: "mp3",
  outputRoot: "",
  count: 1,
  youtubeAccountIds: ["youtube-1"],
};

// ---------- prepare ----------

test("준비 단계는 음원을 만들지 않는다", async () => {
  const jobManager = stubJobManager();
  const result = await prepareSong({ ...PREPARE, direction: "창가에서 보낸 밤" }, { client: scriptedClient(), jobManager });
  assert.equal(result.title, "새벽 4시");
  assert.equal(result.lyrics, LYRICS);
  assert.equal(result.baseStyle, STYLE.prompt);
  assert.equal(result.styles.length, 1);
  assert.equal(jobManager.enqueued.length, 0);
});

test("방향이 비어 있으면 주제를 직접 고른다", async () => {
  const client = scriptedClient({ directions: ["이사를 앞둔 밤의 노래"] });
  const result = await prepareSong({ ...PREPARE, direction: "   " }, { client });

  assert.equal(result.directionPicked, true);
  assert.equal(result.direction, "이사를 앞둔 밤의 노래");
  assert.ok(client.log[0].system.includes("invent fresh Korean song ideas"));
});

test("방향이 이미 있으면 주제를 고르지 않는다", async () => {
  const client = scriptedClient();
  const result = await prepareSong({ ...PREPARE, direction: "직접 적은 방향" }, { client });

  assert.equal(result.directionPicked, false);
  assert.equal(result.direction, "직접 적은 방향");
  assert.equal(client.log.some((entry) => entry.system.includes("invent fresh Korean song ideas")), false);
});

test("영어를 고르면 준비 단계에서 영어 번역을 함께 만든다", async () => {
  const client = scriptedClient({ translations: { en: { title: "4 AM", lyrics: EN_LYRICS } } });
  const result = await prepareSong({ ...PREPARE, direction: "창가", languages: ["ko", "en"] }, { client });

  assert.deepEqual(result.translations.map((entry) => entry.language), ["en"]);
  assert.equal(result.translations[0].lyrics, EN_LYRICS);
  assert.equal(result.translations[0].title, "4 AM");
  // Same musical style, but "Korean" is dropped so SongYUE2 does not ask for a Korean vocal again.
  assert.equal(result.translations[0].style.includes("Korean acoustic"), false);
  assert.ok(result.translations[0].style.includes("acoustic ballad"));
});

test("번역 하나가 실패해도 나머지 준비는 유지된다", async () => {
  const client = scriptedClient({
    translations: { en: { title: "Window Rain", lyrics: EN_LYRICS }, ja: new Error("모델이 일본어를 못 만들었어요") },
  });
  const result = await prepareSong({ ...PREPARE, direction: "창가", languages: ["ko", "en", "ja"] }, { client });

  assert.deepEqual(result.translations.map((entry) => entry.language), ["en"]);
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0].language, "ja");
  assert.match(result.skipped[0].error, /일본어/);
});

test("연주곡은 언어를 고라도 가사를 번역하지 않는다", async () => {
  const client = scriptedClient();
  const result = await prepareSong({ mode: "instrumental", direction: "비 오는 창가", languages: ["ko", "en", "ja"] }, { client });

  assert.deepEqual(result.languages, ["ko"]);
  assert.deepEqual(result.translations, []);
  assert.equal(client.log.some((entry) => entry.system.includes("translate Korean song lyrics")), false);
});

// ---------- queue ----------

test("한국어만 선택하면 한 곡만 만든다", async () => {
  const jobManager = stubJobManager();
  const result = await queueSong(QUEUE, { client: scriptedClient(), jobManager });

  assert.equal(result.songs.length, 1);
  assert.equal(result.songs[0].language, "ko");
  assert.equal(result.songs[0].label, "한국어");
  assert.equal(jobManager.enqueued.length, 1);
  assert.equal(jobManager.enqueued[0].request.lyric, LYRICS);
  assert.deepEqual(jobManager.enqueued[0].request.meta.youtubeAccountIds, ["youtube-1"]);
});

test("준비한 번역을 재사용해 곡을 만든다", async () => {
  const client = scriptedClient();
  const jobManager = stubJobManager();
  const result = await queueSong({
    ...QUEUE,
    languages: ["ko", "en", "ja"],
    translations: [
      { language: "en", title: "4 AM", lyrics: EN_LYRICS, style: STYLE.prompt },
      { language: "ja", title: "夜更け", lyrics: JA_LYRICS, style: STYLE.prompt },
    ],
  }, { client, jobManager });

  assert.deepEqual(result.songs.map((song) => song.language), ["ko", "en", "ja"]);
  assert.deepEqual(result.songs.map((song) => song.label), ["한국어", "영어", "일본어"]);
  assert.equal(jobManager.enqueued.length, 3);
  assert.equal(jobManager.enqueued[1].request.lyric, EN_LYRICS);
  assert.equal(jobManager.enqueued[2].request.lyric, JA_LYRICS);
  // The prepared text is reused, so no translation call is made at this stage.
  assert.equal(client.log.some((entry) => entry.system.includes("translate Korean song lyrics")), false);
});

test("번역이 없으면 생성 시점에 번역한다", async () => {
  const client = scriptedClient({
    translations: { en: { title: "4 AM", lyrics: EN_LYRICS }, ja: { title: "夜更け", lyrics: JA_LYRICS } },
  });
  const jobManager = stubJobManager();
  const result = await queueSong({ ...QUEUE, languages: ["ko", "en", "ja"] }, { client, jobManager });

  assert.deepEqual(result.songs.map((song) => song.language), ["ko", "en", "ja"]);
  assert.equal(jobManager.enqueued.length, 3);
  assert.ok(client.log.some((entry) => entry.system.includes("translate Korean song lyrics")));
});

test("생성 시 번역이 실패해도 한국어 곡은 만들어진다", async () => {
  const client = scriptedClient({ translations: { en: { title: "4 AM", lyrics: EN_LYRICS }, ja: new Error("일본어 실패") } });
  const jobManager = stubJobManager();
  const result = await queueSong({ ...QUEUE, languages: ["ko", "en", "ja"] }, { client, jobManager });

  assert.deepEqual(result.songs.map((song) => song.language), ["ko", "en"]);
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0].language, "ja");
  assert.equal(jobManager.enqueued.length, 2);
});

test("연주곡은 언어를 고라도 한 곡만 만든다", async () => {
  const jobManager = stubJobManager();
  const result = await queueSong({ ...QUEUE, mode: "instrumental", lyrics: "", languages: ["ko", "en", "ja"] }, {
    client: scriptedClient(),
    jobManager,
  });
  assert.deepEqual(result.songs.map((song) => song.language), ["ko"]);
  assert.equal(jobManager.enqueued.length, 1);
});

test("제목이나 스타일이 없으면 만들기 전에 멈춘다", async () => {
  await assert.rejects(
    () => queueSong({ ...QUEUE, title: "" }, { client: scriptedClient(), jobManager: stubJobManager() }),
    (error) => error.code === "TITLE_REQUIRED",
  );
  await assert.rejects(
    () => queueSong({ ...QUEUE, baseStyle: "" }, { client: scriptedClient(), jobManager: stubJobManager() }),
    (error) => error.code === "STYLE_REQUIRED",
  );
  await assert.rejects(
    () => queueSong({ ...QUEUE, lyrics: "" }, { client: scriptedClient(), jobManager: stubJobManager() }),
    (error) => error.code === "LYRICS_REQUIRED",
  );
});

test("유튜브 계정과 곡 수, 출력 옵션이 모든 작업에 전달된다", async () => {
  const jobManager = stubJobManager();
  await queueSong({
    ...QUEUE,
    languages: ["ko", "en"],
    translations: [{ language: "en", title: "4 AM", lyrics: EN_LYRICS, style: STYLE.prompt }],
    count: 3,
    outputFormat: "wav",
    outputRoot: "C:/custom",
    youtubeAccountIds: ["youtube-2", "youtube-5"],
  }, { client: scriptedClient(), jobManager });

  assert.equal(jobManager.enqueued.length, 2);
  for (const job of jobManager.enqueued) {
    assert.equal(job.request.count, 3);
    assert.equal(job.request.outputFormat, "wav");
    assert.equal(job.request.outputRoot, "C:/custom");
    assert.deepEqual(job.request.meta.youtubeAccountIds, ["youtube-2", "youtube-5"]);
  }
});

test("언어를 아예 안 보내도 한국어 곡은 만들어진다", async () => {
  const { languages, ...withoutLanguages } = QUEUE;
  void languages;
  const result = await queueSong(withoutLanguages, { client: scriptedClient(), jobManager: stubJobManager() });
  assert.equal(result.songs.length, 1);
  assert.equal(result.songs[0].language, "ko");
});

test("알 수 없는 언어는 무시된다", async () => {
  const result = await queueSong({ ...QUEUE, languages: ["ko", "fr", "en"], translations: [{ language: "en", title: "4 AM", lyrics: EN_LYRICS, style: STYLE.prompt }] }, {
    client: scriptedClient(),
    jobManager: stubJobManager(),
  });
  assert.deepEqual(result.songs.map((song) => song.language), ["ko", "en"]);
});

test("언어 목록과 라벨이 요청 순서를 그대로 쓴다", () => {
  assert.deepEqual(SONG_LANGUAGES, ["ko", "en", "ja"]);
  assert.deepEqual(LANGUAGE_LABELS, { ko: "한국어", en: "영어", ja: "일본어" });
});
