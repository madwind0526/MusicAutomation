import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import { composeArgs, composeVideo } from "./video-compose.mjs";
import { coverSeed } from "./song-video.mjs";

test("영상은 그림 한 장과 오디오를 1024x1024 mp4로 합친다", () => {
  const args = composeArgs({ imagePath: "cover.jpg", audioPath: "song.wav", outputPath: "out.mp4" });
  assert.equal(args.at(-1), "out.mp4");
  assert.ok(args.includes("-shortest"), "the video ends with the song");
  assert.ok(args.includes("libx264") && args.includes("aac"));
  const filter = args[args.indexOf("-filter_complex") + 1];
  assert.match(filter, /1024:1024/);
  assert.match(filter, /boxblur/);
  assert.match(filter, /overlay/);
});

function fakeSpawn(code, stderr = "") {
  return () => {
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    queueMicrotask(() => {
      if (stderr) child.stderr.emit("data", stderr);
      child.emit("close", code);
    });
    return child;
  };
}

test("ffmpeg가 실패하면 사유와 함께 오류로 알린다", async () => {
  await assert.rejects(
    () => composeVideo({ imagePath: "a", audioPath: "b", outputPath: "c", spawnImpl: fakeSpawn(1, "Invalid data found") }),
    /Invalid data found/,
  );
  assert.equal(await composeVideo({ imagePath: "a", audioPath: "b", outputPath: "c", spawnImpl: fakeSpawn(0) }), "c");
});

test("표지 시드는 같은 곡이면 같고 곡 번호마다 다르다", () => {
  assert.equal(coverSeed("job-1", 1), coverSeed("job-1", 1));
  assert.notEqual(coverSeed("job-1", 1), coverSeed("job-1", 2));
  assert.notEqual(coverSeed("job-1", 1), coverSeed("job-2", 1));
});

// ---------- one picture shared by the songs of a set ----------

import { createVideoComposer } from "./song-video.mjs";

function composerHarness({ failFirst = false } = {}) {
  const made = [];
  const built = [];
  let calls = 0;
  const composer = createVideoComposer({
    getLlm: async () => null,
    env: {},
    makeCover: async (input) => {
      calls += 1;
      made.push(input);
      if (failFirst && calls === 1) throw new Error("ComfyUI 실패");
      return { buffer: Buffer.from(`image-${calls}`), source: "comfy", notes: [], plan: { queries: ["q"], scene: `scene-${calls}` } };
    },
    buildVideo: async ({ cover }) => {
      built.push(cover.buffer.toString());
      return { source: cover.source };
    },
    remove: async () => {},
  });
  return { composer, made, built };
}

const setJob = (id, language, cover, extra = {}) => ({
  id,
  meta: { language, cover },
  request: { title: `${language} 제목`, lyric: `${language} 가사`, style: "own style", mode: language === "inst" ? "instrumental" : "melody", ...extra },
});

test("한 세트의 곡들은 같은 회차의 그림 한 장을 같이 쓴다", async () => {
  const { composer, made, built } = composerHarness();
  const cover = { group: "g1", title: "4 AM", lyrics: "[Verse]\nRain falls past the window", style: "set style" };

  for (const language of ["ko", "en", "ja", "inst"]) await composer({ audioPath: "a", outputPath: "o", job: setJob(`job-${language}`, language, cover), sequence: 1 });

  assert.equal(made.length, 1, "the picture is made once for the four songs");
  assert.equal(new Set(built).size, 1, "all four videos use that one picture");
});

test("같은 세트라도 회차가 다르면 다른 그림을 만든다", async () => {
  const { composer, made, built } = composerHarness();
  const cover = { group: "g1", title: "t", lyrics: "[Verse]\nEnglish words here", style: "s" };

  await composer({ audioPath: "a", outputPath: "o", job: setJob("j1", "ko", cover), sequence: 1 });
  await composer({ audioPath: "a", outputPath: "o", job: setJob("j1", "ko", cover), sequence: 2 });
  await composer({ audioPath: "a", outputPath: "o", job: setJob("j2", "en", cover), sequence: 2 });

  assert.equal(made.length, 2);
  assert.deepEqual(built, ["image-1", "image-2", "image-2"]);
  assert.notEqual(made[0].seed, made[1].seed);
});

test("그림 장면은 곡 자신의 한국어 가사가 아니라 세트의 영어 가사로 정한다", async () => {
  const { composer, made } = composerHarness();
  const cover = { group: "g1", title: "4 AM", lyrics: "[Verse]\nRain falls past the window", style: "set style" };

  await composer({ audioPath: "a", outputPath: "o", job: setJob("j1", "ko", cover, { lyric: "한국어 가사" }), sequence: 1 });

  assert.equal(made[0].lyrics, "[Verse]\nRain falls past the window");
  assert.equal(made[0].title, "4 AM");
  assert.equal(made[0].style, "set style");
  assert.equal(made[0].instrumental, false);
});

test("같은 세트에서는 한 번 세운 그림 계획을 다시 쓴다", async () => {
  const { composer, made } = composerHarness();
  const cover = { group: "g1", title: "t", lyrics: "[Verse]\nEnglish words here", style: "s" };

  await composer({ audioPath: "a", outputPath: "o", job: setJob("j1", "ko", cover), sequence: 1 });
  await composer({ audioPath: "a", outputPath: "o", job: setJob("j1", "ko", cover), sequence: 2 });

  assert.equal(made[0].plan, undefined, "the first song plans from scratch");
  assert.equal(made[1].plan.scene, "scene-1", "later songs reuse the set's plan");
});

test("그림 만들기가 실패하면 기억하지 않고 다음 곡이 다시 시도한다", async () => {
  const { composer, made, built } = composerHarness({ failFirst: true });
  const cover = { group: "g1", title: "t", lyrics: "[Verse]\nEnglish words here", style: "s" };

  await assert.rejects(() => composer({ audioPath: "a", outputPath: "o", job: setJob("j1", "ko", cover), sequence: 1 }), /ComfyUI/);
  await composer({ audioPath: "a", outputPath: "o", job: setJob("j2", "en", cover), sequence: 1 });

  assert.equal(made.length, 2);
  assert.deepEqual(built, ["image-2"]);
});

test("세트가 없는 곡은 자기 가사로 그림을 정하고 서로 그림을 나누지 않는다", async () => {
  const { composer, made } = composerHarness();

  await composer({ audioPath: "a", outputPath: "o", job: setJob("solo-1", "ko", undefined), sequence: 1 });
  await composer({ audioPath: "a", outputPath: "o", job: setJob("solo-2", "ko", undefined), sequence: 1 });

  assert.equal(made.length, 2);
  assert.equal(made[0].lyrics, "ko 가사");
});

test("연주곡만 만들 때는 가사 없이 그림을 정한다", async () => {
  const { composer, made } = composerHarness();
  await composer({ audioPath: "a", outputPath: "o", job: setJob("solo", "inst", undefined), sequence: 1 });
  assert.equal(made[0].instrumental, true);
  assert.equal(made[0].lyrics, "");
});

test("설정에서 고른 앨범 그림 모델이 그림을 만들 때의 환경으로 전달된다", async () => {
  const seen = [];
  const make = (model) => createVideoComposer({
    getLlm: async () => null,
    getComfyModel: async () => model,
    env: { COMFYUI_URL: "http://c" },
    makeCover: async (input) => {
      seen.push(input.env);
      return { buffer: Buffer.from("x"), source: "comfy", notes: [], plan: { queries: ["q"], scene: "s" } };
    },
    buildVideo: async ({ cover }) => ({ source: cover.source }),
    remove: async () => {},
  });
  const cover = { group: "g-model", title: "t", lyrics: "[Verse]\nEnglish words here", style: "s" };
  await make("qwen21")({ audioPath: "a", outputPath: "o", job: setJob("j1", "ko", cover), sequence: 1 });
  await make("auto")({ audioPath: "a", outputPath: "o", job: setJob("j2", "ko", { ...cover, group: "g-auto" }), sequence: 1 });
  assert.equal(seen[0].COVER_COMFY_MODEL, "qwen21");
  assert.equal(seen[0].COMFYUI_URL, "http://c", "다른 환경값은 그대로 둔다");
  assert.equal(seen[1].COVER_COMFY_MODEL, undefined, "자동이면 환경값을 건드리지 않는다");
});
