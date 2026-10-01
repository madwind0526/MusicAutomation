import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { SONG_INDEX_FILE } from "../songyue/sidecar.mjs";
import { applyAfterUpload } from "./after-upload.mjs";

function makeSong(name = "260930-6") {
  const dir = mkdtempSync(path.join(tmpdir(), "music-automation-after-"));
  const video = path.join(dir, `${name}.mp4`);
  writeFileSync(video, "video-bytes");
  writeFileSync(path.join(dir, `${name}-lyric.txt`), "가사");
  writeFileSync(path.join(dir, `${name}-style.txt`), "style");
  writeFileSync(path.join(dir, SONG_INDEX_FILE), JSON.stringify({ [name]: { title: "옛 제목" }, "260930-9": { title: "남는 곡" } }), "utf8");
  return { dir, result: { path: video, folder: dir, fileName: `${name}.mp4` } };
}

test("그냥 두면 파일을 건드리지 않는다", async () => {
  const { dir, result } = makeSong();
  await applyAfterUpload(result, { afterUpload: "keep" });
  assert.equal(result.localState, "kept");
  assert.ok(existsSync(result.path));
  assert.ok(existsSync(path.join(dir, "260930-6-lyric.txt")));
});

test("지우면 영상만 지우고 가사 파일은 남긴다", async () => {
  const { dir, result } = makeSong();
  await applyAfterUpload(result, { afterUpload: "delete" });
  assert.equal(result.localState, "deleted");
  assert.equal(existsSync(path.join(dir, "260930-6.mp4")), false);
  assert.equal(existsSync(path.join(dir, "260930-6-lyric.txt")), true);
  assert.equal(existsSync(path.join(dir, "260930-6-style.txt")), true);
});

test("이동하면 영상과 가사·스타일 파일이 함께 보관 폴더로 간다", async () => {
  const { dir, result } = makeSong();
  const archive = path.join(dir, "archive", "youtube");
  await applyAfterUpload(result, { afterUpload: "move", moveFolder: archive, title: "새 제목" });

  assert.equal(result.localState, "moved");
  assert.equal(result.path, path.join(archive, "260930-6.mp4"));
  assert.equal(result.folder, archive);
  assert.equal(readFileSync(result.path, "utf8"), "video-bytes");
  assert.equal(readFileSync(path.join(archive, "260930-6-lyric.txt"), "utf8"), "가사");
  assert.equal(readFileSync(path.join(archive, "260930-6-style.txt"), "utf8"), "style");
  for (const name of ["260930-6.mp4", "260930-6-lyric.txt", "260930-6-style.txt"]) {
    assert.equal(existsSync(path.join(dir, name)), false, `${name} left the source folder`);
  }
});

test("이동하면 제목도 보관 폴더의 목록으로 옮겨지고 원래 목록에서는 빠진다", async () => {
  const { dir, result } = makeSong();
  const archive = path.join(dir, "archive");
  await applyAfterUpload(result, { afterUpload: "move", moveFolder: archive, title: "새 제목" });

  const archiveIndex = JSON.parse(readFileSync(path.join(archive, SONG_INDEX_FILE), "utf8"));
  assert.equal(archiveIndex["260930-6"].title, "새 제목");
  const sourceIndex = JSON.parse(readFileSync(path.join(dir, SONG_INDEX_FILE), "utf8"));
  assert.equal(sourceIndex["260930-6"], undefined);
  assert.equal(sourceIndex["260930-9"].title, "남는 곡", "other songs keep their titles");
});

test("가사 파일이 없는 곡도 영상만 옮겨진다", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "music-automation-after-"));
  const video = path.join(dir, "260930-3.mp4");
  writeFileSync(video, "video");
  const result = { path: video, folder: dir, fileName: "260930-3.mp4" };
  await applyAfterUpload(result, { afterUpload: "move", moveFolder: path.join(dir, "archive") });

  assert.equal(result.localState, "moved");
  assert.equal(result.localError, undefined);
});

test("보관 폴더에 같은 이름이 있으면 덮어쓰지 않고 번호를 붙이며 가사 파일도 같은 번호를 따른다", async () => {
  const { dir, result } = makeSong();
  const archive = path.join(dir, "archive");
  mkdirSync(archive);
  writeFileSync(path.join(archive, "260930-6.mp4"), "older");

  await applyAfterUpload(result, { afterUpload: "move", moveFolder: archive });

  assert.equal(readFileSync(path.join(archive, "260930-6.mp4"), "utf8"), "older");
  assert.equal(path.basename(result.path), "260930-6-1.mp4");
  assert.equal(readFileSync(path.join(archive, "260930-6-1-lyric.txt"), "utf8"), "가사");
});

test("이동 폴더가 잘못되어도 던지지 않고 사유만 남기며 파일은 그대로 둔다", async () => {
  const { result } = makeSong();
  await applyAfterUpload(result, { afterUpload: "move", moveFolder: "상대/경로" });

  assert.equal(result.localState, "kept");
  assert.match(result.localError, /이동할 폴더/);
  assert.ok(existsSync(result.path));
});
