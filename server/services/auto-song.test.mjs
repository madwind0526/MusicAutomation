import assert from "node:assert/strict";
import test from "node:test";

import { SongYueJobManager } from "../songyue/job-manager.mjs";
import { readInstrumentalLyric } from "../songyue/request.mjs";
import { LANGUAGE_LABELS, pickStyleIndex, prepareSong, queueSong, SONG_LANGUAGES } from "./auto-song.mjs";
import { STYLE_COUNT } from "./llm.mjs";

const STYLE = {
  id: "style-1",
  genre: "Korean acoustic ballad",
  name: "Quiet Window",
  prompt: "Style: Korean acoustic ballad with warm vocals, Vocals are intimate and natural, Tempo slow, Mood: nostalgic",
};

const INST_STYLE = {
  id: "style-1",
  genre: "Cinematic ambient",
  name: "Quiet Window Instrumental",
  prompt: "Style: Cinematic ambient with solo felt piano, Felt piano and soft pads create a quiet dawn, Tempo slow, Mood: nostalgic",
};

/** The model is asked for STYLE_COUNT alternatives; the tests only care about the drawn one, so the
 *  fixtures share one prompt and differ only in genre. The draw itself is covered further down. */
function alternatives(style) {
  return {
    styles: Array.from({ length: STYLE_COUNT }, (_, index) => ({
      ...style,
      id: `style-${index + 1}`,
      genre: `${style.genre} ${index + 1}`,
      name: `${style.name} ${index + 1}`,
    })),
  };
}

const LYRICS = `[Verse 1]\n창밖에 비가 온다\n\n[Chorus]\n아직 잠들지 못한 밤`;

const EN_LYRICS = `[Verse 1]\nRain falls past the window\n\n[Chorus]\nA night that will not sleep`;

const JA_LYRICS = `[Verse 1]\n窓の外で雨が降る\n\n[Chorus]\n眠れない夜のまま`;

/** Handed out in order, so a batch of N songs is provably N different songs rather than N copies. */
const SON_TEXTS = Array.from({ length: 12 }, (_, index) => ({
  title: index === 0 ? "새벽 4시" : `가사 ${index + 1}번 곡`,
  lyrics: index === 0 ? LYRICS : `[Verse 1]\n${index + 1}번째 밤의 가사\n\n[Chorus]\n다른 후렴을 불러 본다`,
}));

/** A fake LLM that answers each prompt shape in turn, so the pipeline can run without a model. */
// `startAt` skips the texts already used by the song that is on the form: without a prepare step the first
// song comes from the form, so the model's first answer is the second song.
function scriptedClient({ translations = {}, startAt = 0 } = {}) {
  const log = [];
  let written = startAt;
  return {
    log,
    async complete(system, user) {
      log.push({ system, user });
      if (system.includes("translate Korean song lyrics")) {
        const language = /into English/.test(user) ? "en" : /into Simplified Chinese/.test(user) ? "zh" : "ja";
        const answer = translations[language];
        if (answer instanceof Error) throw answer;
        if (!answer) throw new Error(`no ${language} translation`);
        return JSON.stringify(answer);
      }
      // The instrumental style prompt has no vocal clause and its answer may not name vocals.
      if (system.includes("instrumental pieces")) return JSON.stringify(alternatives(INST_STYLE));
      if (system.includes("music producer")) return JSON.stringify(alternatives(STYLE));
      if (user.includes("Design an instrumental piece")) {
        return JSON.stringify({ title: "새벽비", instrumentalPrompt: "Fingerstyle guitar and felt piano" });
      }
      const song = SON_TEXTS[Math.min(written, SON_TEXTS.length - 1)];
      written += 1;
      return JSON.stringify(song);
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
  assert.equal(result.styles.length, STYLE_COUNT);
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

test("출력 옵션이 모든 작업에 전달되고 한 작업은 한 곡만 만든다", async () => {
  const jobManager = stubJobManager();
  await queueSong({
    ...QUEUE,
    languages: ["ko", "en"],
    translations: [{ language: "en", title: "4 AM", lyrics: EN_LYRICS, style: STYLE.prompt }],
    count: 3,
    outputFormat: "wav",
    outputRoot: "C:/custom",
  }, { client: scriptedClient({ startAt: 1, translations: { en: { title: "4 AM", lyrics: EN_LYRICS } } }), jobManager });

  // 3 different songs x 2 languages, and each one is rendered on its own.
  assert.equal(jobManager.enqueued.length, 6);
  const korean = jobManager.enqueued.filter((job) => job.request.meta.language === "ko");
  assert.equal(new Set(korean.map((job) => job.request.title)).size, 3);
  for (const job of jobManager.enqueued) {
    assert.equal(job.request.count, 1);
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
  assert.deepEqual(SONG_LANGUAGES, ["ko", "en", "ja", "zh", "inst"]);
  assert.deepEqual(LANGUAGE_LABELS, { ko: "한국어", en: "영어", ja: "일본어", zh: "중국어", inst: "악기만" });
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

test("한국어도 체크를 해제할 수 있고, 해제하면 한국어 곡만 만들지 않는다", async () => {
  const jobManager = stubJobManager();
  const client = scriptedClient({ translations: { en: { title: "4 AM", lyrics: EN_LYRICS } } });
  const result = await queueSong({ ...QUEUE, direction: "창가", languages: ["en", "inst"] }, { client, jobManager });

  assert.deepEqual(result.songs.map((song) => song.language), ["en", "inst"]);
  assert.deepEqual(jobManager.enqueued.map((job) => job.request.meta.language), ["en", "inst"]);
  // The Korean lyric is still the source of the translation and of the shared picture.
  assert.equal(jobManager.enqueued[0].request.lyric, EN_LYRICS);
  assert.equal(new Set(jobManager.enqueued.map((job) => job.request.meta.cover)).size, 1);
});

test("한국어를 빼도 곡이 여럿이면 곡마다 나머지 트랙이 만들어진다", async () => {
  const jobManager = stubJobManager();
  const client = scriptedClient({ startAt: 1, translations: { en: { title: "4 AM", lyrics: EN_LYRICS } } });
  const result = await queueSong({ ...QUEUE, direction: "창가", languages: ["en"], translations: [{ language: "en", title: "4 AM", lyrics: EN_LYRICS, style: STYLE.prompt }], count: 3 }, { client, jobManager });

  assert.equal(result.songs.length, 3, "영어 트랙 3곡");
  assert.ok(result.songs.every((song) => song.language === "en"));
  assert.equal(jobManager.enqueued.some((job) => job.request.meta.language === "ko"), false);
});

test("아무 트랙도 고르지 않으면 한국어로 돌아가 아무것도 안 만드는 일은 없다", async () => {
  const jobManager = stubJobManager();
  const result = await queueSong({ ...QUEUE, languages: [] }, { client: scriptedClient(), jobManager });
  assert.deepEqual(result.songs.map((song) => song.language), ["ko"]);
});

test("연주곡 모드는 한국어를 체크하지 않아도 연주곡 한 곡을 만든다", async () => {
  const jobManager = stubJobManager();
  const result = await queueSong({ ...QUEUE, mode: "instrumental", lyrics: "", languages: ["en"] }, { client: scriptedClient(), jobManager });
  assert.equal(jobManager.enqueued.length, 1);
  assert.equal(jobManager.enqueued[0].request.mode, "instrumental");
  assert.equal(result.songs.length, 1);
});

test("네 개를 모두 고르고 10곡이면 트랙마다 다른 곡 10개짜리 작업이 4개 생긴다", async () => {
  const client = scriptedClient({
    startAt: 1,
    translations: { en: { title: "4 AM", lyrics: EN_LYRICS }, ja: { title: "夜更け", lyrics: JA_LYRICS } },
  });
  const jobManager = stubJobManager();
  await queueSong({ ...QUEUE, direction: "창가", languages: ["ko", "en", "ja", "inst"], count: 10 }, { client, jobManager });

  assert.equal(jobManager.enqueued.length, 40, "4 tracks x 10 different songs");
  // Every job renders exactly one song, so SongYUE2 never repeats the same lyrics.
  assert.ok(jobManager.enqueued.every((job) => job.request.count === 1));
  const korean = jobManager.enqueued.filter((job) => job.request.meta.language === "ko").map((job) => job.request.title);
  assert.equal(new Set(korean).size, 10, "10곡은 제목이 전부 다르다");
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
      return JSON.stringify(alternatives(STYLE));
    },
  };
  const jobManager = stubJobManager();
  const result = await queueSong({ ...QUEUE, direction: "창가", languages: ["ko", "inst"] }, { client, jobManager });

  assert.deepEqual(result.songs.map((song) => song.language), ["ko"]);
  assert.equal(result.skipped[0].language, "inst");
});

// ---------- all four tracks, end to end ----------

test("네 개를 모두 체크하면 트랙마다 SongYUE2 요청이 나가고 두 곡은 서로 다르다", async () => {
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

  assert.deepEqual(queued.songs.map((song) => song.language), ["ko", "en", "ja", "inst", "ko", "en", "ja", "inst"], "song one's four tracks, then song two's");
  assert.equal(payloads.length, 8, "4 tracks x 2 different songs");

  const byLyric = (lyric) => payloads.filter((p) => p.lyric === lyric);
  const instrumental = payloads.filter((p) => p.mode === "instrumental");

  // Song one is the prepared one, untouched.
  assert.equal(byLyric(LYRICS).length, 1, "첫 곡의 한국어 가사는 준비한 그대로, 한 번만 만든다");
  assert.ok(byLyric(LYRICS).every((p) => p.style === STYLE.prompt));
  // English and Japanese: translated lyrics, the same musical style without the word "Korean".
  assert.equal(byLyric(EN_LYRICS).length, 2);
  assert.ok(byLyric(EN_LYRICS).every((p) => !p.style.includes("Korean") && p.style.includes("acoustic ballad")));
  assert.equal(byLyric(JA_LYRICS).length, 2);
  assert.ok(byLyric(JA_LYRICS).every((p) => !p.style.includes("Korean")));
  // Instrumental: no lyrics at all (the instrumental template) and its own vocal-free style.
  assert.equal(instrumental.length, 2);
  assert.ok(instrumental.every((p) => p.lyric === readInstrumentalLyric() && p.style === INST_STYLE.prompt));

  // Song two is written fresh from the same direction, so it must not repeat the prepared lyrics.
  const secondSong = SON_TEXTS[1].lyrics;
  assert.equal(byLyric(secondSong).length, 1, "둘째 곡은 새 가사로 한 번 생성된다");
  assert.notEqual(secondSong, LYRICS);

  // Each track uploads to its own channel, two songs per track.
  for (const language of ["ko", "en", "ja", "inst"]) {
    assert.equal(uploads.filter((entry) => entry === language).length, 2, `${language} 채널로 2곡`);
  }
});

// ---------- different lyrics and styles per song ----------

test("스타일은 후보 중에서 무작위로 고르고 범위를 벗어나지 않는다", () => {
  assert.equal(pickStyleIndex(5, () => 0), 0);
  assert.equal(pickStyleIndex(5, () => 0.5), 2);
  assert.equal(pickStyleIndex(5, () => 0.999), 4);
  assert.equal(pickStyleIndex(5, () => 1), 4, "random()이 1을 줘도 마지막 후보를 넘지 않는다");
  assert.equal(pickStyleIndex(0), -1);
  assert.equal(pickStyleIndex(1, () => 0.9), 0);
});

test("준비 단계는 후보 5개 중 무작위 하나를 기본 스타일로 쓴다", async () => {
  const styles = Array.from({ length: STYLE_COUNT }, (_, index) => ({
    ...STYLE,
    id: `style-${index + 1}`,
    genre: `genre ${index + 1}`,
    name: `name ${index + 1}`,
    prompt: `${STYLE.prompt} #${index + 1}`,
  }));
  const client = {
    async complete(system) {
      if (system.includes("music producer")) return JSON.stringify({ styles });
      return JSON.stringify(SON_TEXTS[0]);
    },
  };
  const realRandom = Math.random;
  try {
    Math.random = () => 0.7;
    const prepared = await prepareSong({ mode: "melody", direction: "창가", languages: ["ko"] }, { client });
    assert.equal(STYLE_COUNT, 5);
    assert.equal(prepared.styles.length, 5);
    assert.equal(prepared.selectedStyleIndex, 3);
    assert.equal(prepared.baseStyle, styles[3].prompt);
  } finally {
    Math.random = realRandom;
  }
});

test("곡 수가 여럿이면 둘째 곡부터 가사와 스타일을 새로 쓰고 첫 곡은 입력한 그대로다", async () => {
  const client = scriptedClient({ startAt: 1 });
  const jobManager = stubJobManager();
  await queueSong({ ...QUEUE, direction: "TESTDIR-창가", count: 3 }, { client, jobManager });

  const titles = jobManager.enqueued.map((job) => job.request.title);
  assert.equal(new Set(titles).size, 3, "세 곡의 제목이 모두 다르다");
  assert.equal(jobManager.enqueued[0].request.lyric, LYRICS, "첫 곡은 화면에 있던 가사 그대로");
  assert.equal(jobManager.enqueued[0].request.style, STYLE.prompt);
  assert.notEqual(jobManager.enqueued[1].request.lyric, LYRICS);
  assert.notEqual(jobManager.enqueued[1].request.lyric, jobManager.enqueued[2].request.lyric);
  // The two extra songs each asked the model for lyrics and for a style set of their own.
  assert.equal(client.log.filter((entry) => entry.system.includes("music producer")).length, 2);
});

test("직접 입력한 방향은 모든 곡에 쓰이고 앱이 고른 방향은 곡마다 새로 고른다", async () => {
  const typedClient = scriptedClient({ startAt: 1 });
  await queueSong({ ...QUEUE, direction: "TESTDIR-창가", count: 3 }, { client: typedClient, jobManager: stubJobManager() });
  const mentioning = (client) => client.log.filter((entry) => entry.user.includes("TESTDIR-창가")).length;
  assert.ok(mentioning(typedClient) >= 4, "입력한 방향은 둘째·셋째 곡의 가사와 스타일 요청에 그대로 들어간다");

  const randomClient = scriptedClient({ startAt: 1 });
  await queueSong({ ...QUEUE, direction: "TESTDIR-창가", count: 3, randomDirection: true }, { client: randomClient, jobManager: stubJobManager() });
  assert.equal(mentioning(randomClient), 0, "앱이 고른 방향이면 추가 곡은 새 주제를 쓴다");
});

test("뒤의 곡을 쓰지 못해도 이미 큐에 넣은 첫 곡은 남고 실패한 곡 번호를 알려 준다", async () => {
  const client = {
    async complete() {
      throw new Error("LLM 실패");
    },
  };
  const jobManager = stubJobManager();
  const result = await queueSong({ ...QUEUE, direction: "창가", count: 3 }, { client, jobManager });

  assert.equal(result.songs.length, 1, "화면에 있던 첫 곡");
  assert.equal(jobManager.enqueued.length, 1);
  assert.deepEqual(result.skipped.map((item) => item.song), [2, 3]);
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

test("중국어 트랙은 일본어 다음 순서로 번역되어 곡으로 만들어진다", async () => {
  const ZH_LYRICS = "[Verse 1]\n窗外下着雨\n\n[Chorus]\n还没睡着的夜晚";
  const client = scriptedClient({
    translations: {
      en: { title: "4 AM", lyrics: EN_LYRICS },
      ja: { title: "夜更け", lyrics: JA_LYRICS },
      zh: { title: "凌晨四点", lyrics: ZH_LYRICS },
    },
  });
  const jobManager = stubJobManager();
  const result = await queueSong({ ...QUEUE, direction: "창가", languages: ["ko", "zh", "inst", "ja", "en"] }, { client, jobManager });

  assert.deepEqual(result.songs.map((song) => song.language), ["ko", "en", "ja", "zh", "inst"], "트랙 순서는 고정이다");
  const chinese = jobManager.enqueued.find((job) => job.request.meta.language === "zh");
  assert.equal(chinese.request.lyric, ZH_LYRICS);
  assert.equal(chinese.request.title, "凌晨四点");
  assert.equal(chinese.request.mode, "melody");
  assert.equal(chinese.request.style.includes("Korean"), false, "스타일에서 Korean이 빠진다");
});

// ---------- songs drawn from the instruction lists ----------

const PICKS_AUTUMN = { style: "이별 뒤 담담하게 회상하는 이야기", vocal: "허스키한 중저음 여성 보컬", mood: "쓸쓸하지만 끝은 따뜻한 분위기", genre: "soul ballad", album: "thick oil painting with visible brush strokes", season: "autumn", seasonLabel: "가을", seasonSource: "auto" };
const PICKS_SECOND = { style: "퇴근길에 하루를 다독이는 이야기", vocal: "깊고 따뜻한 중저음 남성 보컬", mood: "사색적이고 담담한 분위기", genre: "bossa nova", album: "ink wash painting", season: "autumn", seasonLabel: "가을", seasonSource: "auto" };

/** A stand-in for the instruction service that hands out the given songs one after another. */
function stubInstruction(songs) {
  const calls = [];
  return {
    calls,
    async pickSong(options = {}) {
      calls.push(options);
      return songs[(calls.length - 1) % songs.length];
    },
  };
}

/** The scripted model, except that a request for exactly one style gets one style (a fixed genre asks for that). */
function singleStyleClient(base = scriptedClient({ startAt: 1 })) {
  return {
    log: base.log,
    async complete(system, user) {
      if (system.includes("music producer") && /Put exactly 1 style/.test(system)) {
        base.log.push({ system, user });
        const genre = /The genre is fixed: ([^.]+)\./.exec(system)?.[1] ?? "x";
        // An instrumental style names no voice at all, or it is thrown away.
        const prompt = system.includes("instrumental pieces")
          ? `${genre}, slow unhurried tempo, warm piano sound, upright bass, soft brushed drums`
          : `Style: ${genre} with warm vocals, Piano, Vocals are warm, Tempo slow, Mood: calm`;
        return JSON.stringify({ styles: [{ id: "style-1", genre, name: `${genre} style`, prompt }] });
      }
      // base.complete writes its own log entry.
      return base.complete(system, user);
    },
  };
}

test("목록이 있으면 준비 단계가 목록에서 뽑은 구성으로 방향을 만들고 장르로 스타일 하나를 만든다", async () => {
  const instruction = stubInstruction([PICKS_AUTUMN]);
  const client = singleStyleClient(scriptedClient());
  const result = await prepareSong({ mode: "melody", direction: "", languages: ["ko"] }, { client, instruction });

  assert.deepEqual(result.picks, PICKS_AUTUMN);
  assert.equal(result.directionPicked, true);
  assert.equal(result.direction, "이별 뒤 담담하게 회상하는 이야기. 가을에 어울리는 노래. 허스키한 중저음 여성 보컬, 쓸쓸하지만 끝은 따뜻한 분위기.");
  assert.equal(result.styles.length, 1, "장르가 정해졌으니 후보 5개가 아니라 1개");
  assert.match(result.baseStyle, /soul ballad/);
  assert.equal(result.selectedStyleIndex, 0);
  const lyricPrompt = client.log.find((entry) => entry.user.includes("Write finished, high quality Korean lyrics"));
  assert.match(lyricPrompt.user, /이별 뒤 담담하게 회상하는 이야기\. 가을에 어울리는 노래\./, "가사 요청에 이야기·계절·보컬·분위기가 들어간다");
  const stylePrompt = client.log.find((entry) => entry.system.includes("music producer"));
  assert.match(stylePrompt.system, /The genre is fixed: soul ballad/);
});

test("장르 목록이 비어 있으면 후보 5개 중 랜덤으로 예전처럼 고른다", async () => {
  const { genre, ...withoutGenre } = PICKS_AUTUMN;
  void genre;
  const result = await prepareSong({ mode: "melody", direction: "", languages: ["ko"] }, { client: scriptedClient(), instruction: stubInstruction([withoutGenre]) });
  assert.equal(result.styles.length, STYLE_COUNT);
  assert.equal(result.picks.genre, undefined);
});

test("방향을 직접 입력하면 목록을 쓰지 않는다", async () => {
  const instruction = stubInstruction([PICKS_AUTUMN]);
  const result = await prepareSong({ mode: "melody", direction: "내가 쓴 방향", languages: ["ko"] }, { client: scriptedClient(), instruction });
  assert.equal(instruction.calls.length, 0);
  assert.equal(result.picks, null);
  assert.equal(result.direction, "내가 쓴 방향");
});

test("목록에 쓸 것이 없으면(null) 예전 문구 풀로 방향을 만든다", async () => {
  const instruction = { pickSong: async () => null };
  const result = await prepareSong({ mode: "melody", direction: "", languages: ["ko"] }, { client: scriptedClient(), instruction });
  assert.equal(result.picks, null);
  assert.ok(result.direction.length > 10);
});

test("연주곡 방향에는 보컬을 넣지 않는다", async () => {
  const result = await prepareSong({ mode: "instrumental", direction: "", languages: ["ko"] }, { client: singleStyleClient(scriptedClient()), instruction: stubInstruction([PICKS_AUTUMN]) });
  assert.equal(result.direction, "이별 뒤 담담하게 회상하는 이야기. 가을에 어울리는 노래. 쓸쓸하지만 끝은 따뜻한 분위기.");
});

test("큐에 넣을 때 첫 곡의 앨범 화풍은 화면에서 온 구성이고 다음 곡들은 목록에서 새로 뽑는다", async () => {
  const instruction = stubInstruction([PICKS_SECOND]);
  const client = singleStyleClient(scriptedClient({ startAt: 1 }));
  const jobManager = stubJobManager();
  await queueSong({ ...QUEUE, direction: "방향", picks: PICKS_AUTUMN, count: 3 }, { client, jobManager, instruction });

  assert.equal(instruction.calls.length, 2, "둘째·셋째 곡만 새로 뽑는다");
  assert.ok(instruction.calls.every((call) => typeof call.random === "function"), "한 난수기에서 이어서 뽑는다");
  const covers = jobManager.enqueued.map((job) => job.request.meta.cover);
  assert.equal(covers[0].artStyle, PICKS_AUTUMN.album);
  assert.equal(covers[1].artStyle, PICKS_SECOND.album);
  assert.equal(covers[2].artStyle, PICKS_SECOND.album);
  assert.equal(jobManager.enqueued[0].request.lyric, LYRICS, "첫 곡은 화면 내용 그대로");
  const prompts = client.log.filter((entry) => entry.user.includes("Write finished, high quality Korean lyrics")).map((entry) => entry.user);
  assert.equal(prompts.length, 2);
  assert.ok(prompts.every((prompt) => prompt.includes("퇴근길에 하루를 다독이는 이야기")), "둘째·셋째 곡의 가사는 새로 뽑은 이야기로 쓴다");
  assert.ok(client.log.filter((entry) => entry.system.includes("music producer")).every((entry) => /The genre is fixed: bossa nova/.test(entry.system)), "새로 뽑은 장르로 스타일을 만든다");
});

test("한 곡의 트랙들은 같은 앨범 화풍을 공유하고 연주곡 트랙은 뽑힌 장르에 묶이지 않는다", async () => {
  const client = singleStyleClient(scriptedClient({ startAt: 1, translations: { en: { title: "4 AM", lyrics: EN_LYRICS } } }));
  const jobManager = stubJobManager();
  await queueSong({ ...QUEUE, direction: "방향", picks: PICKS_AUTUMN, languages: ["ko", "en", "inst"], translations: [{ language: "en", title: "4 AM", lyrics: EN_LYRICS, style: STYLE.prompt }] }, { client, jobManager, instruction: stubInstruction([PICKS_SECOND]) });

  const covers = jobManager.enqueued.map((job) => job.request.meta.cover);
  assert.equal(new Set(covers).size, 1);
  assert.equal(covers[0].artStyle, PICKS_AUTUMN.album);
  const instrumentalStyle = client.log.find((entry) => entry.system.includes("instrumental pieces"));
  assert.doesNotMatch(instrumentalStyle.system, /The genre is fixed/, "연주곡은 장르를 스스로 고른다");
  assert.match(instrumentalStyle.system, /never give the same genre twice/);
});

test("브라우저가 보낸 구성은 알려진 글자 항목만 받고 길이를 줄인다", async () => {
  const jobManager = stubJobManager();
  await queueSong({ ...QUEUE, direction: "방향", picks: { album: "x".repeat(900), style: 123, evil: "<script>", genre: { a: 1 } } }, { client: singleStyleClient(), jobManager, instruction: stubInstruction([PICKS_SECOND]) });
  assert.equal(jobManager.enqueued[0].request.meta.cover.artStyle.length, 300);

  const none = stubJobManager();
  await queueSong({ ...QUEUE, direction: "방향", picks: { style: 123, evil: "x" } }, { client: singleStyleClient(), jobManager: none, instruction: stubInstruction([PICKS_SECOND]) });
  assert.equal(none.enqueued[0].request.meta.cover.artStyle, undefined, "쓸 수 있는 항목이 없으면 구성이 없는 것과 같다");
});

test("목록 서비스가 없으면 구성이 와도 예전 방식 그대로다", async () => {
  const jobManager = stubJobManager();
  await queueSong({ ...QUEUE, direction: "방향", picks: PICKS_AUTUMN, count: 2 }, { client: scriptedClient({ startAt: 1 }), jobManager });
  assert.equal(jobManager.enqueued[0].request.meta.cover.artStyle, undefined);
  assert.equal(jobManager.enqueued.length, 2);
});

// ---------- song length ----------

const SHORT_NOTE = /about two and a half minutes/;
const lyricRequests = (client) => client.log.filter((entry) => entry.user.includes("Write finished, high quality Korean lyrics"));

test("짧게를 고르면 준비하는 가사 요청에 짧은 구조가 들어가고 결과에 표시된다", async () => {
  const client = scriptedClient();
  const result = await prepareSong({ direction: "방향", languages: ["ko"], length: "short" }, { client });
  assert.equal(result.short, true);
  assert.match(lyricRequests(client)[0].user, SHORT_NOTE);
});

test("길이를 고르지 않으면 보통 길이로 쓴다", async () => {
  const client = scriptedClient();
  const result = await prepareSong({ direction: "방향", languages: ["ko"] }, { client });
  assert.equal(result.short, false);
  assert.doesNotMatch(lyricRequests(client)[0].user, SHORT_NOTE);
});

test("섞기는 비율에 따라 일부만 짧게 하고 0%와 100%는 항상 같다", async () => {
  const none = scriptedClient();
  assert.equal((await prepareSong({ direction: "방향", languages: ["ko"], length: "mixed", shortPercent: 0 }, { client: none })).short, false);
  const all = scriptedClient();
  assert.equal((await prepareSong({ direction: "방향", languages: ["ko"], length: "mixed", shortPercent: 100 }, { client: all })).short, true);
});

test("연주곡은 길이를 고르는 일이 없고 그대로 둔다", async () => {
  const client = scriptedClient();
  const result = await prepareSong({ direction: "방향", mode: "instrumental", languages: ["ko"], length: "short" }, { client });
  assert.equal(result.short, false);
  assert.ok(client.log.every((entry) => !SHORT_NOTE.test(entry.user)));
});

test("곡이 여럿이면 둘째 곡부터 새로 쓰는 가사에 짧은 구조가 들어간다", async () => {
  const client = scriptedClient({ startAt: 1 });
  await queueSong({ ...QUEUE, direction: "방향", count: 2, length: "short" }, { client, jobManager: stubJobManager() });
  const requests = lyricRequests(client);
  assert.equal(requests.length, 1, "첫 곡은 화면에 있는 내용을 쓰므로 새로 쓴 것은 둘째 곡 하나다");
  assert.match(requests[0].user, SHORT_NOTE);
});
