import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createUploadRegistry } from "./upload-registry.mjs";
import { styleTags, uploadLibrarySong, youtubeMetadata } from "./library-upload.mjs";

const account = (role) => ({ id: `youtube-${role}`, role, label: `${role} 채널`, clientId: "c", clientSecret: "s", refreshToken: "r" });
const SETTINGS = {
  youtube: {
    privacyStatus: "public",
    afterUpload: "move",
    moveFolder: "G:/MusicAutomation",
    accounts: ["ko", "en", "ja", "inst"].map(account),
  },
};

const song = (lyrics, extra = {}) => ({
  id: "261001-21",
  stem: "261001-21",
  title: "제목",
  lyrics,
  style: "Style: ballad",
  path: "C:/out/261001-21.mp4",
  root: "C:/out",
  ...extra,
});

function harness(overrides = {}) {
  const uploads = [];
  const moves = [];
  const registry = createUploadRegistry(path.join(mkdtempSync(path.join(tmpdir(), "music-automation-registry-")), "uploads.json"));
  return {
    uploads,
    moves,
    registry,
    options: {
      settings: SETTINGS,
      registry,
      uploader: { uploadFile: async (input) => { uploads.push(input); return { id: "vid123" }; } },
      applyMove: async (local, options) => { moves.push(options); local.path = "G:/MusicAutomation/261001-21.mp4"; local.localState = "moved"; },
      ...overrides,
    },
  };
}

test("곡의 트랙에 맞는 채널로 올라간다", async () => {
  for (const [lyrics, role] of [["[Verse]\n안녕 하루", "ko"], ["[Verse]\nStanding alone", "en"], ["[Verse]\n灯りを消した", "ja"], ["[Intro]\n[Instrumental]", "inst"]]) {
    const { uploads, options } = harness();
    const result = await uploadLibrarySong({ song: song(lyrics), ...options });
    assert.equal(uploads[0].account.role, role);
    assert.equal(result.role, role);
  }
});

test("성공하면 업로드가 기록되고 G: 이동까지 한다", async () => {
  const { moves, registry, options } = harness();
  const result = await uploadLibrarySong({ song: song("[Verse]\n안녕 하루"), ...options });

  assert.equal(result.url, "https://www.youtube.com/watch?v=vid123");
  assert.equal(result.localState, "moved");
  assert.equal(result.path, "G:/MusicAutomation/261001-21.mp4");
  assert.equal(moves[0].moveFolder, "G:/MusicAutomation");
  assert.equal(moves[0].title, "제목", "the title goes along into the archive's list");
  assert.equal((await registry.get("261001-21")).videoId, "vid123");
});

test("가사는 설명란에 들어가고 연주곡은 가사 없이 올라간다", async () => {
  const vocal = harness();
  await uploadLibrarySong({ song: song("[Verse]\n안녕 하루"), ...vocal.options });
  assert.match(vocal.uploads[0].description, /안녕 하루/);
  assert.equal(vocal.uploads[0].privacyStatus, "public");

  const inst = harness();
  await uploadLibrarySong({ song: song("[Intro]\n[Instrumental]"), ...inst.options });
  assert.equal(inst.uploads[0].description, "제목\n\nMusic Automation 연주곡");
});

test("그 트랙의 채널이 연결되어 있지 않으면 올리기 전에 거절한다", async () => {
  const { uploads, options } = harness({ settings: { youtube: { ...SETTINGS.youtube, accounts: [account("ko")] } } });
  await assert.rejects(
    () => uploadLibrarySong({ song: song("[Verse]\nStanding alone"), ...options }),
    (error) => error.code === "CHANNEL_NOT_LINKED" && /영어 채널/.test(error.message),
  );
  assert.equal(uploads.length, 0);
});

test("MP4가 아니거나 이미 올린 곡은 거절한다", async () => {
  const mp3 = harness();
  await assert.rejects(() => uploadLibrarySong({ song: song("[Verse]\n가사", { path: "C:/out/261001-21.mp3" }), ...mp3.options }), (e) => e.code === "SONG_NOT_VIDEO");

  const twice = harness();
  await uploadLibrarySong({ song: song("[Verse]\n안녕 하루"), ...twice.options });
  await assert.rejects(() => uploadLibrarySong({ song: song("[Verse]\n안녕 하루"), ...twice.options }), (e) => e.code === "ALREADY_UPLOADED");
  assert.equal(twice.uploads.length, 1);
});

test("업로드가 실패하면 기록하지도 옮기지도 않는다", async () => {
  const { moves, registry, options } = harness({ uploader: { uploadFile: async () => { throw new Error("quotaExceeded"); } } });
  await assert.rejects(() => uploadLibrarySong({ song: song("[Verse]\n안녕 하루"), ...options }), /quotaExceeded/);
  assert.equal(moves.length, 0);
  assert.equal(await registry.get("261001-21"), null);
});

test("메타데이터는 제목·가사·태그로 만든다", () => {
  const meta = youtubeMetadata({ title: "곡", lyrics: "[Verse]\n가사", style: "Style: x", instrumental: false });
  assert.equal(meta.title, "곡");
  assert.deepEqual(meta.tags, ["x", "melody"]);
});

test("업로드 기록은 동시에 끝나도 서로 덮어쓰지 않는다", async () => {
  const registry = createUploadRegistry(path.join(mkdtempSync(path.join(tmpdir(), "music-automation-registry-")), "uploads.json"));
  await Promise.all([registry.record("a", { videoId: "1" }), registry.record("b", { videoId: "2" }), registry.record("c", { videoId: "3" })]);
  assert.deepEqual(Object.keys(await registry.all()).sort(), ["a", "b", "c"]);
});

test("태그는 장르만 짧게 쓰고 긴 스타일 문장 전체를 넣지 않는다", () => {
  const long = "Style: Korean acoustic ballad built around a single piano and warm string pad, with a husky, breath-filled female vocal carrying every line like a quiet confession, " + "Fingerpicked acoustic guitar doubles the piano melody in the verses, ".repeat(12);
  assert.ok(long.length > 500);
  const tags = styleTags(long, false);
  assert.deepEqual(tags, ["Korean acoustic ballad built", "melody"].map((tag, index) => (index === 0 ? tags[0] : tag)));
  assert.ok(tags[0].length <= 30 && tags[0].startsWith("Korean acoustic ballad"));
  assert.ok(tags.join(",").length <= 500, "YouTube의 태그 전체 길이 한도");
});

test("한 줄 태그형 연주곡 스타일에서는 첫 장르를 태그로 쓴다", () => {
  assert.deepEqual(styleTags("Jazz ballad, slow unhurried tempo, cinematic warmth, warm piano sound, upright bass", true), ["Jazz ballad", "instrumental"]);
  assert.deepEqual(styleTags("", true), ["instrumental"]);
  assert.deepEqual(styleTags("Style: soul ballad with warm vocals, Smooth piano", false), ["soul ballad", "melody"]);
});
