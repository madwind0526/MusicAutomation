import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { applyAfterUpload } from "./after-upload.mjs";

function makeSong(name = "260930-6") {
  const dir = mkdtempSync(path.join(tmpdir(), "music-automation-after-"));
  const video = path.join(dir, `${name}.mp4`);
  writeFileSync(video, "video-bytes");
  writeFileSync(path.join(dir, `${name}-lyric.txt`), "가사");
  return { dir, result: { path: video, folder: dir, fileName: `${name}.mp4` } };
}

test("그냥 두면 파일을 건드리지 않는다", async () => {
  const { result } = makeSong();
  await applyAfterUpload(result, { afterUpload: "keep" });
  assert.equal(result.localState, "kept");
  assert.ok(existsSync(result.path));
});

test("지우면 영상만 지우고 가사 파일은 남긴다", async () => {
  const { dir, result } = makeSong();
  await applyAfterUpload(result, { afterUpload: "delete" });
  assert.equal(result.localState, "deleted");
  assert.equal(existsSync(path.join(dir, "260930-6.mp4")), false);
  assert.equal(existsSync(path.join(dir, "260930-6-lyric.txt")), true);
});

test("이동하면 영상이 보관 폴더로 가고 곡의 경로가 새 위치로 바뀐다", async () => {
  const { dir, result } = makeSong();
  const archive = path.join(dir, "archive", "youtube");
  await applyAfterUpload(result, { afterUpload: "move", moveFolder: archive });

  assert.equal(result.localState, "moved");
  assert.equal(result.path, path.join(archive, "260930-6.mp4"));
  assert.equal(result.folder, archive);
  assert.equal(readFileSync(result.path, "utf8"), "video-bytes");
  assert.equal(existsSync(path.join(dir, "260930-6.mp4")), false);
  assert.equal(existsSync(path.join(dir, "260930-6-lyric.txt")), true);
});

test("보관 폴더에 같은 이름이 있으면 덮어쓰지 않고 번호를 붙인다", async () => {
  const { dir, result } = makeSong();
  const archive = path.join(dir, "archive");
  mkdirSync(archive);
  writeFileSync(path.join(archive, "260930-6.mp4"), "older");

  await applyAfterUpload(result, { afterUpload: "move", moveFolder: archive });

  assert.equal(readFileSync(path.join(archive, "260930-6.mp4"), "utf8"), "older");
  assert.equal(path.basename(result.path), "260930-6-1.mp4");
});

test("이동 폴더가 잘못되어도 던지지 않고 사유만 남기며 파일은 그대로 둔다", async () => {
  const { result } = makeSong();
  await applyAfterUpload(result, { afterUpload: "move", moveFolder: "상대/경로" });

  assert.equal(result.localState, "kept");
  assert.match(result.localError, /이동할 폴더/);
  assert.ok(existsSync(result.path));
});
