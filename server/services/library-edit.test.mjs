import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { SONG_INDEX_FILE } from "../songyue/sidecar.mjs";
import { readLibrary } from "./library.mjs";
import { MAX_TITLE_LENGTH, updateLibrarySong } from "./library-edit.mjs";

function makeFolder() {
  const root = mkdtempSync(path.join(tmpdir(), "music-automation-edit-"));
  writeFileSync(path.join(root, "260930-3.mp4"), "video");
  writeFileSync(path.join(root, "260930-3-lyric.txt"), "원래 가사", "utf8");
  writeFileSync(path.join(root, "260930-3-style.txt"), "original style", "utf8");
  writeFileSync(path.join(root, "260930-4.mp4"), "video");
  writeFileSync(path.join(root, SONG_INDEX_FILE), JSON.stringify({ "260930-4": { title: "다른 곡" } }), "utf8");
  return root;
}

const songOf = async (root, id) => (await readLibrary({ outputRoot: root })).songs.find((song) => song.id === id);

test("제목만 바꾸면 가사와 스타일은 그대로다", async () => {
  const root = makeFolder();
  const result = await updateLibrarySong({ outputRoot: root, id: "260930-3", title: "  새   제목  " });

  assert.equal(result.title, "새 제목");
  const song = await songOf(root, "260930-3");
  assert.equal(song.title, "새 제목");
  assert.equal(song.lyrics, "원래 가사");
  assert.equal(song.style, "original style");
});

test("스타일과 가사를 고치면 그 곡의 파일만 바뀐다", async () => {
  const root = makeFolder();
  await updateLibrarySong({ outputRoot: root, id: "260930-3", style: "  Style: new ballad  ", lyrics: "[Verse]\n새 가사" });

  const song = await songOf(root, "260930-3");
  assert.equal(song.style, "Style: new ballad");
  assert.equal(song.lyrics, "[Verse]\n새 가사");
  assert.equal((await songOf(root, "260930-4")).title, "다른 곡", "other songs keep their titles");
});

test("고친 파일은 BOM과 함께 저장되어 메모장에서도 한글이 보인다", async () => {
  const root = makeFolder();
  await updateLibrarySong({ outputRoot: root, id: "260930-3", lyrics: "한글 가사" });
  assert.equal(readFileSync(path.join(root, "260930-3-lyric.txt"), "utf8").charCodeAt(0), 0xfeff);
});

test("빈 제목·빈 스타일·너무 긴 값은 거절한다", async () => {
  const root = makeFolder();
  const reject = (input, code) => assert.rejects(() => updateLibrarySong({ outputRoot: root, id: "260930-3", ...input }), (error) => error.code === code);
  await reject({ title: "   " }, "TITLE_REQUIRED");
  await reject({ title: "가".repeat(MAX_TITLE_LENGTH + 1) }, "TITLE_TOO_LONG");
  await reject({ style: "  " }, "STYLE_REQUIRED");
  await reject({ style: "a".repeat(2001) }, "STYLE_TOO_LONG");
  await reject({ lyrics: "가".repeat(20001) }, "LYRICS_TOO_LONG");
});

test("없는 곡이면 404로 알린다", async () => {
  const root = makeFolder();
  await assert.rejects(() => updateLibrarySong({ outputRoot: root, id: "260930-99", title: "제목" }), (error) => error.status === 404);
});
