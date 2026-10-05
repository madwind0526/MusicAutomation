import assert from "node:assert/strict";
import test from "node:test";

import { buildRegenerationRequest, detectTrack, isInstrumentalSong } from "./regenerate.mjs";

const song = (lyrics, extra = {}) => ({ id: "260930-7", title: "제목", lyrics, style: "Style: ballad", format: "mp4", ...extra });

test("태그만 있는 가사는 연주곡으로 본다", () => {
  assert.equal(isInstrumentalSong(song("[Intro]\n[Instrumental]\n\n[End]")), true);
  assert.equal(isInstrumentalSong(song("")), true);
  assert.equal(isInstrumentalSong(song("[Verse]\n가사")), false);
});

test("가사의 글자로 어느 트랙인지 알아본다", () => {
  assert.equal(detectTrack(song("[Verse]\n안녕 하루")), "ko");
  assert.equal(detectTrack(song("[Verse]\n灯りを消した")), "ja");
  assert.equal(detectTrack(song("[Verse]\n窗外下着雨")), "zh", "한자뿐이고 가나·한글이 없으면 중국어");
  assert.equal(detectTrack(song("[Verse]\n窓の外は雨 雨")), "ja", "가나가 있으면 일본어");
  assert.equal(detectTrack(song("[Verse]\nStanding alone")), "en");
  assert.equal(detectTrack(song("[Intro]\n[Instrumental]")), "inst");
});

test("다시 만들기 요청은 수정한 가사와 스타일을 그대로 쓰고 자동 업로드하지 않는다", () => {
  const request = buildRegenerationRequest(song("[Verse]\n고친 가사", { style: "Style: edited" }), { outputRoot: "C:/out" });

  assert.equal(request.lyric, "[Verse]\n고친 가사");
  assert.equal(request.style, "Style: edited");
  assert.equal(request.mode, "melody");
  assert.equal(request.count, 1);
  assert.equal(request.outputFormat, "mp4");
  assert.equal(request.outputRoot, "C:/out");
  assert.deepEqual(request.meta, { language: "ko", noUpload: true, regeneratedFrom: "260930-7" });
});

test("연주곡은 연주곡 모드로 다시 만든다", () => {
  const request = buildRegenerationRequest(song("[Intro]\n[Instrumental]"), { outputRoot: "C:/out" });
  assert.equal(request.mode, "instrumental");
  assert.equal(request.meta.language, "inst");
});

test("알 수 없는 형식은 mp4로 만든다", () => {
  assert.equal(buildRegenerationRequest(song("[Verse]\n가사", { format: "flac" }), { outputRoot: "C:/out" }).outputFormat, "mp4");
  assert.equal(buildRegenerationRequest(song("[Verse]\n가사", { format: "mp3" }), { outputRoot: "C:/out" }).outputFormat, "mp3");
});
