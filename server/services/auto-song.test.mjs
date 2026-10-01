import assert from "node:assert/strict";
import test from "node:test";

import { SongYueJobManager } from "../songyue/job-manager.mjs";
import { readInstrumentalLyric } from "../songyue/request.mjs";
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
function scriptedClient({ translations = {} } = {}) {
  const log = [];
  return {
    log,
    async complete(system, user) {
      log.push({ system, user });
      if (system.includes("translate Korean song lyrics")) {
        const language = /into English/.test(user) ? "en" : "ja";
        const answer = translations[language];
        if (answer instanceof Error) throw answer;
        if (!answer) throw new Error(`no ${language} translation`);
        return JSON.stringify(answer);
      }
      // The instrumental style prompt has no vocal clause and its answer may not name vocals.
      if (system.includes("instrumental pieces")) return JSON.stringify({ styles: [INST_STYLE] });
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

test("방향이 비어 있으면 문구 목록에서 주제를 조합해 고른다", async () => {
  const client = scriptedClient();
  const result = await prepareSong({ ...PREPARE, direction: "   " }, { client });

  assert.equal(result.directionPicked, true);
  assert.match(result.direction, /노래. .+ 보컬, .+ 분위기.$/);
  // The topic comes from the local phrase file, so no model call is spent on it.
  assert.equal(client.log.some((entry) => entry.user.includes("Invent one song direction")), false);
});

test("방향이 이미 있으면 주제를 고르지 않는다", async () => {
  const result = await prepareSong({ ...PREPARE, direction: "직접 적은 방향" }, { client: scriptedClient() });

  assert.equal(result.directionPicked, false);
  assert.equal(result.direction, "직접 적은 방향");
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
  assert.equal(jobManager.enqueued[0].request.meta.language, "ko");
  assert.ok(jobManager.enqueued[0].request.meta.cover.group, "a picture group is set even for one song");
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

test("곡 수와 출력 옵션이 모든 작업에 전달된다", async () => {
  const jobManager = stubJobManager();
  await queueSong({
    ...QUEUE,
    languages: ["ko", "en"],
    translations: [{ language: "en", title: "4 AM", lyrics: EN_LYRICS, style: STYLE.prompt }],
    count: 3,
    outputFormat: "wav",
    outputRoot: "C:/custom",
  }, { client: scriptedClient(), jobManager });

  assert.equal(jobManager.enqueued.length, 2);
  for (const job of jobManager.enqueued) {
    assert.equal(job.request.count, 3);
    assert.equal(job.request.outputFormat, "wav");
    assert.equal(job.request.outputRoot, "C:/custom");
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
  assert.deepEqual(SONG_LANGUAGES, ["ko", "en", "ja", "inst"]);
  assert.deepEqual(LANGUAGE_LABELS, { ko: "한국어", en: "영어", ja: "일본어", inst: "악기만" });
});

// ---------- instrumental-only track ----------

test("악기만을 고르면 준비 단계에서 가사 번역 없이 연주곡 스타일을 따로 만든다", async () => {
  const client = scriptedClient();
  const result = await prepareSong({ ...PREPARE, direction: "창가", languages: ["ko", "inst"] }, { client });

  assert.deepEqual(result.translations.map((entry) => entry.language), ["inst"]);
  assert.equal(result.translations[0].title, "새벽비");
  assert.equal(client.log.some((entry) => entry.system.includes("translate Korean song lyrics")), false);
  assert.ok(client.log.some((entry) => entry.user.includes("Design an instrumental piece")));
});

test("악기만 곡은 연주곡 모드 작업이고 언어 표식이 inst이다", async () => {
  const jobManager = stubJobManager();
  const result = await queueSong({ ...QUEUE, direction: "창가", languages: ["ko", "inst"] }, { client: scriptedClient(), jobManager });

  assert.deepEqual(result.songs.map((song) => song.language), ["ko", "inst"]);
  assert.equal(result.songs[1].label, "악기만");
  assert.equal(jobManager.enqueued[0].request.mode, "melody");
  assert.equal(jobManager.enqueued[1].request.mode, "instrumental");
  assert.deepEqual(jobManager.enqueued.map((job) => job.request.meta.language), ["ko", "inst"]);
});

test("체크하지 않은 언어는 곡을 만들지 않는다", async () => {
  const jobManager = stubJobManager();
  const result = await queueSong({ ...QUEUE, direction: "창가", languages: ["ko", "inst"] }, { client: scriptedClient(), jobManager });

  assert.equal(result.songs.some((song) => song.language === "en" || song.language === "ja"), false);
  assert.equal(jobManager.enqueued.length, 2);
});

test("네 개를 모두 고르고 10곡이면 트랙마다 10곡짜리 작업이 4개 생긴다", async () => {
  const client = scriptedClient({
    translations: { en: { title: "4 AM", lyrics: EN_LYRICS }, ja: { title: "夜更け", lyrics: JA_LYRICS } },
  });
  const jobManager = stubJobManager();
  await queueSong({ ...QUEUE, direction: "창가", languages: ["ko", "en", "ja", "inst"], count: 10 }, { client, jobManager });

  assert.deepEqual(jobManager.enqueued.map((job) => job.request.meta.language), ["ko", "en", "ja", "inst"]);
  assert.ok(jobManager.enqueued.every((job) => job.request.count === 10));
});

test("이미 연주곡인 곡에는 악기만 트랙을 더하지 않는다", async () => {
  const jobManager = stubJobManager();
  const result = await queueSong({ ...QUEUE, mode: "instrumental", lyrics: "", languages: ["ko", "inst"] }, {
    client: scriptedClient(),
    jobManager,
  });
  assert.deepEqual(result.songs.map((song) => song.language), ["ko"]);
});

test("악기만 생성이 실패해도 나머지 곡은 만들어진다", async () => {
  const client = {
    async complete(system, user) {
      if (user.includes("Design an instrumental piece")) throw new Error("연주곡 실패");
      return JSON.stringify({ styles: [STYLE] });
    },
  };
  const jobManager = stubJobManager();
  const result = await queueSong({ ...QUEUE, direction: "창가", languages: ["ko", "inst"] }, { client, jobManager });

  assert.deepEqual(result.songs.map((song) => song.language), ["ko"]);
  assert.equal(result.skipped[0].language, "inst");
});

// ---------- all four tracks, end to end ----------

const INST_STYLE = {
  id: "style-1",
  genre: "Cinematic ambient",
  name: "Quiet Window Instrumental",
  prompt: "Style: Cinematic ambient with solo felt piano, Felt piano and soft pads create a quiet dawn, Tempo slow, Mood: nostalgic",
};

test("네 개를 모두 체크하면 한 번 준비한 가사·스타일에서 트랙별 SongYUE2 요청이 나간다", async () => {
  const base = scriptedClient({
    translations: { en: { title: "4 AM", lyrics: EN_LYRICS }, ja: { title: "夜更け", lyrics: JA_LYRICS } },
  });
  const client = {
    log: base.log,
    complete: (system, user) =>
      base.complete(system, user),
  };

  const prepared = await prepareSong({ mode: "melody", direction: "창가에서 보낸 밤", languages: ["ko", "en", "ja", "inst"] }, { client });

  const payloads = [];
  const uploads = [];
  let serial = 0;
  const manager = new SongYueJobManager({
    client: {
      async generate(payload) {
        payloads.push(payload);
        return { status: "completed", output: { path: payload.fileName, fileName: payload.fileName, format: payload.outputFormat } };
      },
    },
    allocateOutput: async ({ outputFormat }) => {
      serial += 1;
      return { folder: "C:\Output", fileName: `${serial}.${outputFormat}`, path: `C:\Output\${serial}.${outputFormat}`, stem: String(serial) };
    },
    uploadSong: async (result, job) => {
      uploads.push(job.meta.language);
      return null;
    },
  });

  const queued = await queueSong({
    ...QUEUE,
    direction: prepared.direction,
    title: prepared.title,
    lyrics: prepared.lyrics,
    baseStyle: prepared.baseStyle,
    languages: ["ko", "en", "ja", "inst"],
    translations: prepared.translations,
    count: 2,
  }, { client, jobManager: manager });
  await manager.waitForIdle();

  assert.deepEqual(queued.songs.map((song) => song.language), ["ko", "en", "ja", "inst"]);
  assert.equal(payloads.length, 8, "4 tracks x 2 songs each");

  const byTrack = (index) => payloads.slice(index * 2, index * 2 + 2);
  const [ko, en, ja, inst] = [0, 1, 2, 3].map(byTrack);

  // Korean: the prepared lyrics and style untouched.
  assert.ok(ko.every((p) => p.lyric === LYRICS && p.style === STYLE.prompt && p.mode === "melody"));
  // English and Japanese: translated lyrics, the same musical style without the word "Korean".
  assert.ok(en.every((p) => p.lyric === EN_LYRICS && p.mode === "melody" && !p.style.includes("Korean") && p.style.includes("acoustic ballad")));
  assert.ok(ja.every((p) => p.lyric === JA_LYRICS && p.mode === "melody" && !p.style.includes("Korean")));
  // Instrumental: no lyrics at all (the instrumental template) and its own vocal-free style.
  assert.ok(inst.every((p) => p.lyric === readInstrumentalLyric() && p.mode === "instrumental" && p.style === INST_STYLE.prompt));

  // Each track uploads to its own channel, two songs per track.
  assert.deepEqual(uploads, ["ko", "ko", "en", "en", "ja", "ja", "inst", "inst"]);
});

// ---------- make only, no upload ----------

test("업로드하지 않기를 고르면 모든 곡 작업에 업로드 보류 표시가 붙는다", async () => {
  const jobManager = stubJobManager();
  await queueSong({ ...QUEUE, direction: "창가", languages: ["ko", "inst"], upload: false }, { client: scriptedClient(), jobManager });

  assert.equal(jobManager.enqueued.length, 2);
  assert.ok(jobManager.enqueued.every((job) => job.request.meta.noUpload === true));
});

test("기본은 업로드하는 것이라 표시가 붙지 않는다", async () => {
  const jobManager = stubJobManager();
  await queueSong({ ...QUEUE, direction: "창가", languages: ["ko", "inst"] }, { client: scriptedClient(), jobManager });
  assert.ok(jobManager.enqueued.every((job) => job.request.meta.noUpload === undefined));
});

// ---------- one album picture for the whole set ----------

test("한 세트의 곡들은 같은 그림 묶음을 가리키고 영어 가사가 장면의 재료가 된다", async () => {
  const client = scriptedClient({
    translations: { en: { title: "4 AM", lyrics: EN_LYRICS }, ja: { title: "夜更け", lyrics: JA_LYRICS } },
  });
  const jobManager = stubJobManager();
  await queueSong({ ...QUEUE, direction: "창가", languages: ["ko", "en", "ja", "inst"] }, { client, jobManager });

  const covers = jobManager.enqueued.map((job) => job.request.meta.cover);
  assert.equal(new Set(covers).size, 1, "all four jobs hold the very same cover object");
  assert.ok(covers[0].group);
  // The Korean job was queued before the translation existed; the shared object has the English
  // lyric by the time the picture is made.
  assert.equal(covers[0].lyrics, EN_LYRICS);
  assert.equal(covers[0].title, "4 AM");
  assert.equal(covers[0].style, STYLE.prompt);
});

test("영어를 고르지 않으면 한국어 가사가 그림 재료로 남는다", async () => {
  const jobManager = stubJobManager();
  await queueSong({ ...QUEUE, direction: "창가", languages: ["ko", "inst"] }, { client: scriptedClient(), jobManager });

  assert.equal(jobManager.enqueued[0].request.meta.cover.lyrics, LYRICS);
});

test("서로 다른 배치는 그림 묶음이 다르다", async () => {
  const jobManager = stubJobManager();
  await queueSong(QUEUE, { client: scriptedClient(), jobManager });
  await queueSong(QUEUE, { client: scriptedClient(), jobManager });

  assert.notEqual(jobManager.enqueued[0].request.meta.cover.group, jobManager.enqueued[1].request.meta.cover.group);
});
