import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { deleteLibrarySong, readLibrary } from "./library.mjs";
import { SONG_INDEX_FILE } from "../songyue/sidecar.mjs";

const BOM = "\uFEFF";

function makeFolder(files) {
  const root = mkdtempSync(path.join(tmpdir(), "music-automation-library-"));
  for (const [name, contents] of Object.entries(files)) {
    writeFileSync(path.join(root, name), contents, "utf8");
  }
  return root;
}

test("가사·스타일 사이드카를 붙여 곡 목록으로 읽는다", async () => {
  const root = makeFolder({
    "260929-1.mp3": "audio",
    [`260929-1-lyric.txt`]: BOM + "[Verse]\n창가에 별빛이 내려와",
    [`260929-1-style.txt`]: BOM + "Style: acoustic folk, Vocals are warm, Tempo 90 bpm",
    [SONG_INDEX_FILE]: JSON.stringify({ "260929-1": { title: "밤의 편지" } }),
    "notes.txt": "무시되는 파일",
  });

  const { songs } = await readLibrary({ outputRoot: root });

  assert.equal(songs.length, 1);
  assert.equal(songs[0].id, "260929-1");
  assert.equal(songs[0].fileName, "260929-1.mp3");
  assert.equal(songs[0].format, "mp3");
  assert.equal(songs[0].title, "밤의 편지");
  // The BOM must not leak into the text the user pastes elsewhere.
  assert.equal(songs[0].lyrics, "[Verse]\n창가에 별빛이 내려와");
  assert.equal(songs[0].style, "Style: acoustic folk, Vocals are warm, Tempo 90 bpm");
});

test("제목 색인이 없으면 파일명으로 제목 대신 보여 준다", async () => {
  const root = makeFolder({ "260929-7.mp3": "audio" });
  const { songs } = await readLibrary({ outputRoot: root });
  assert.equal(songs[0].title, "260929-7");
  assert.equal(songs[0].lyrics, "");
});

test("가장 최근 곡이 먼저 온다", async () => {
  const root = makeFolder({
    "260929-1.mp3": "a",
    "260929-2.mp3": "b",
    "260929-10.mp3": "c",
  });
  const { songs } = await readLibrary({ outputRoot: root });
  // Numeric collation, so 10 sorts after 2 rather than before it.
  assert.deepEqual(songs.map((song) => song.serial), [10, 2, 1]);
});

test("음향 파일이 없으면 사이드카만으로는 곡으로 보지 않는다", async () => {
  const root = makeFolder({ "260929-1-lyric.txt": "가사" });
  const { songs } = await readLibrary({ outputRoot: root });
  assert.equal(songs.length, 0);
});

test("삭제는 음원과 두 사이드카만 지우고 다른 곡은 남긴다", async () => {
  const root = makeFolder({
    "260929-1.mp3": "a",
    "260929-1-lyric.txt": "가사 1",
    "260929-1-style.txt": "스타일 1",
    "260929-2.mp3": "b",
    "260929-2-lyric.txt": "가사 2",
    "260929-2-style.txt": "스타일 2",
    [SONG_INDEX_FILE]: JSON.stringify({ "260929-1": { title: "첫 곡" }, "260929-2": { title: "둘째 곡" } }),
  });

  const result = await deleteLibrarySong({ id: "260929-1", outputRoot: root });

  assert.equal(result.id, "260929-1");
  assert.deepEqual(result.removed.sort(), ["260929-1-lyric.txt", "260929-1-style.txt", "260929-1.mp3"]);
  assert.deepEqual(readdirSync(root).sort(), [".songs.json", "260929-2-lyric.txt", "260929-2-style.txt", "260929-2.mp3"]);

  // The title index has to follow, or the surviving song would lose its name.
  const index = JSON.parse(readFileSync(path.join(root, SONG_INDEX_FILE), "utf8"));
  assert.equal(index["260929-1"], undefined);
  assert.equal(index["260929-2"].title, "둘째 곡");
});

test("마지막 곡을 지우면 빈 색인 파일까지 정리한다", async () => {
  const root = makeFolder({
    "260929-1.mp3": "a",
    [SONG_INDEX_FILE]: JSON.stringify({ "260929-1": { title: "유일한 곡" } }),
  });

  await deleteLibrarySong({ id: "260929-1", outputRoot: root });

  assert.deepEqual(readdirSync(root), []);
});

test("경로를 벗어나는 조작은 삭제되지 않는다", async () => {
  const root = makeFolder({ "260929-1.mp3": "a" });
  for (const id of ["..", "../260929-1", "%2e%2e", "260929-1/../../package", "260929-1 ", "", "abc", "260929-1.mp3"]) {
    assert.equal(await deleteLibrarySong({ id, outputRoot: root }), null, `id=${id}`);
  }
  assert.deepEqual(readdirSync(root), ["260929-1.mp3"]);
});

test("없는 곡 삭제는 null을 돌려준다", async () => {
  const root = makeFolder({ "260929-1.mp3": "a" });
  assert.equal(await deleteLibrarySong({ id: "260929-9", outputRoot: root }), null);
});
