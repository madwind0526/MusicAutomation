import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { buildLyricText, buildStyleText, readSongIndex, writeSongSidecars } from "./sidecar.mjs";

const STYLE = "Style: Korean acoustic folk ballad with warm vocals, Vocals are intimate, Tempo medium-slow, Mood: nostalgic";
const LYRICS = "[Verse]\n창가에 별빛이 내려와\n\n[Chorus]\n오늘의 마음을 멜로디에 담아";

test("가사 파일에는 가사만 들어간다", () => {
  // The user pastes these files straight into other tools, so a title or a mode label would be
  // noise that has to be deleted by hand.
  assert.equal(buildLyricText({ lyric: LYRICS, title: "밤의 편지", mode: "melody" }), LYRICS);
});

test("스타일 파일에는 스타일 프롬프트만 들어간다", () => {
  const text = buildStyleText({
    style: STYLE,
    title: "밤의 편지",
    mode: "melody",
    styleIndex: 1,
    styleCandidates: ["다른 스타일", STYLE, "또 다른", "마지막"],
  });
  assert.equal(text, STYLE);
  for (const forbidden of ["제목:", "모드:", "스타일:", "선택", "SongYUE2 스타일 프롬프트:"]) {
    assert.equal(text.includes(forbidden), false, `${forbidden} 이(가) 남아 있음`);
  }
});

test("앞뒤 공백과 CRLF은 정리되되 내용은 그대로 남는다", () => {
  assert.equal(buildLyricText({ lyric: "  [Verse]\r\n가사 1\r\n가사 2  " }), "[Verse]\n가사 1\n가사 2");
});

test("생성된 두 파일은 UTF-8 BOM과 함께 저장된다", async () => {
  const folder = mkdtempSync(path.join(tmpdir(), "music-automation-sidecar-"));
  const result = await writeSongSidecars({ folder, stem: "260929-1", lyric: LYRICS, style: STYLE, title: "밤의 편지" });

  assert.equal(result.lyricName, "260929-1-lyric.txt");
  assert.equal(result.styleName, "260929-1-style.txt");

  const lyric = readFileSync(path.join(folder, result.lyricName), "utf8");
  const style = readFileSync(path.join(folder, result.styleName), "utf8");
  // Notepad and the Explorer preview show Korean correctly only with the BOM.
  assert.equal(lyric.charCodeAt(0), 0xfeff);
  assert.equal(lyric, `\uFEFF${LYRICS}\n`);
  assert.equal(style, `\uFEFF${STYLE}\n`);
  assert.deepEqual(readdirSync(folder), [".songs.json", "260929-1-lyric.txt", "260929-1-style.txt"]);
});

test("제목은 사이드카 대신 색인 파일에 모인다", async () => {
  const folder = mkdtempSync(path.join(tmpdir(), "music-automation-sidecar-"));
  await writeSongSidecars({ folder, stem: "260929-1", lyric: LYRICS, style: STYLE, title: "밤의 편지" });
  await writeSongSidecars({ folder, stem: "260929-2", lyric: LYRICS, style: STYLE, title: "두 번째 밤" });

  const index = await readSongIndex(folder);
  assert.equal(index["260929-1"].title, "밤의 편지");
  assert.equal(index["260929-2"].title, "두 번째 밤");
  // The lyrics file must never gain a title line from a later write.
  assert.equal(readFileSync(path.join(folder, "260929-1-lyric.txt"), "utf8"), `\uFEFF${LYRICS}\n`);
});

test("색인 파일이 없거나 깨져 있으면 빈 목록으로 읽는다", async () => {
  const folder = mkdtempSync(path.join(tmpdir(), "music-automation-sidecar-"));
  assert.deepEqual(await readSongIndex(folder), {});
});
