import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createHiddenList } from "./library-hidden.mjs";

async function tempFile() {
  return path.join(await mkdtemp(path.join(os.tmpdir(), "hidden-")), "hidden.json");
}

test("파일이 없으면 숨긴 곡이 없다", async () => {
  assert.equal((await createHiddenList(await tempFile()).all()).size, 0);
});

test("숨긴 곡은 다시 읽어도 남아 있고 중복되지 않는다", async () => {
  const file = await tempFile();
  await createHiddenList(file).add(["261006-1", "261006-2"]);
  await createHiddenList(file).add(["261006-2", "261006-3"]);
  assert.deepEqual([...(await createHiddenList(file).all())].sort(), ["261006-1", "261006-2", "261006-3"]);
});

test("다시 보기는 숨긴 곡을 모두 되돌린다", async () => {
  const file = await tempFile();
  const hidden = createHiddenList(file);
  await hidden.add(["261006-1"]);
  await hidden.clear();
  assert.equal((await hidden.all()).size, 0);
  assert.equal(JSON.parse(await readFile(file, "utf8")).length, 0);
});

test("동시에 숨겨도 서로의 기록을 잃지 않는다", async () => {
  const hidden = createHiddenList(await tempFile());
  await Promise.all([hidden.add(["a"]), hidden.add(["b"]), hidden.add(["c"])]);
  assert.deepEqual([...(await hidden.all())].sort(), ["a", "b", "c"]);
});

test("문자열이 아닌 값은 받지 않는다", async () => {
  const hidden = createHiddenList(await tempFile());
  await hidden.add(["ok", 5, null, "", { a: 1 }]);
  assert.deepEqual([...(await hidden.all())], ["ok"]);
});
