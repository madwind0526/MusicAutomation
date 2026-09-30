import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { listDirectory } from "./browse.mjs";

function makeTree() {
  const root = mkdtempSync(path.join(tmpdir(), "music-automation-browse-"));
  mkdirSync(path.join(root, "output"));
  mkdirSync(path.join(root, "가사"));
  mkdirSync(path.join(root, ".git"));
  writeFileSync(path.join(root, "README.txt"), "무시되는 파일", "utf8");
  return root;
}

test("하위 폴더만 이름순으로 돌려주고 파일과 숨김 폴더는 뺀다", async () => {
  const root = makeTree();

  const result = await listDirectory(root);

  assert.equal(result.path, root);
  assert.deepEqual(
    result.entries.map((entry) => entry.name),
    ["가사", "output"],
  );
  assert.ok(result.entries.every((entry) => entry.isDirectory));
});

test("상위 폴더 경로를 함께 돌려준다", async () => {
  const root = makeTree();

  const result = await listDirectory(path.join(root, "output"));

  assert.equal(result.parent, root);
});

test("드라이브 루트에서는 parent가 null이다", async () => {
  const driveRoot = path.parse(process.cwd()).root;

  const result = await listDirectory(driveRoot);

  assert.equal(result.parent, null);
});

test("경로가 없거나 파일이면 오류 메시지를 돌려주고 던지지 않는다", async () => {
  const root = makeTree();

  const missing = await listDirectory(path.join(root, "없는-폴더"));
  assert.ok(missing.error);
  assert.deepEqual(missing.entries, []);

  const filePath = path.join(root, "README.txt");
  const notADir = await listDirectory(filePath);
  assert.ok(notADir.error);
});

test("경로를 비워 두면 홈 폴더를 연다", async () => {
  const result = await listDirectory();

  assert.ok(result.path);
  assert.ok(Array.isArray(result.shortcuts) && result.shortcuts.length > 0);
});
