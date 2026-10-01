import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createJobStore } from "./job-store.mjs";

function tempFile() {
  return path.join(mkdtempSync(path.join(tmpdir(), "music-automation-store-")), "jobs.json");
}

test("저장한 작업 목록을 다시 읽는다", async () => {
  const store = createJobStore(tempFile());
  await store.save([{ id: "a" }]);
  assert.deepEqual(store.load(), [{ id: "a" }]);
});

test("파일이 없으면 빈 목록이다", () => {
  assert.deepEqual(createJobStore(tempFile()).load(), []);
});

test("파일이 잠깐 잠겨 교체가 실패해도 다시 시도해서 저장한다", async () => {
  const file = tempFile();
  let failures = 2;
  const store = createJobStore(file, {
    retryDelayMs: 1,
    renameImpl: async (from, to) => {
      if (failures-- > 0) throw Object.assign(new Error("busy"), { code: "EBUSY" });
      return rename(from, to);
    },
  });
  await store.save([{ id: "kept" }]);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).jobs[0].id, "kept");
});

test("다른 종류의 오류는 재시도하지 않고 그대로 알린다", async () => {
  let calls = 0;
  const store = createJobStore(tempFile(), {
    renameImpl: async () => {
      calls += 1;
      throw Object.assign(new Error("disk"), { code: "ENOSPC" });
    },
  });
  await assert.rejects(() => store.save([]), /disk/);
  assert.equal(calls, 1);
});
