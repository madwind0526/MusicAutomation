import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { pickDirection, readDirectionPool } from "./direction-pool.mjs";

const POOL = { content: ["내용 하나", "내용 둘"], vocal: ["보컬 하나", "보컬 둘"], mood: ["분위기 하나", "분위기 둘"] };

test("번들된 문구 파일은 세 칸 모두 충분히 채워져 있다", () => {
  const pool = readDirectionPool();
  assert.ok(pool.content.length >= 15);
  assert.ok(pool.vocal.length >= 10);
  assert.ok(pool.mood.length >= 10);
  for (const phrase of [...pool.content, ...pool.vocal, ...pool.mood]) assert.match(phrase, /[가-힣]/);
});

test("내용·가수·분위기를 칸마다 하나씩 뽑아 조합한다", () => {
  assert.equal(pickDirection({ pool: POOL, random: () => 0 }), "내용 하나. 보컬 하나, 분위기 하나.");
  assert.equal(pickDirection({ pool: POOL, random: () => 0.99 }), "내용 둘. 보컬 둘, 분위기 둘.");
});

test("세 칸이 서로 독립적으로 뽑혀 조합 수가 곱으로 늘어난다", () => {
  const seen = new Set();
  const values = [0, 0.99];
  for (const a of values) for (const b of values) for (const c of values) {
    const queue = [a, b, c];
    seen.add(pickDirection({ pool: POOL, random: () => queue.shift() }));
  }
  assert.equal(seen.size, 8);
});

test("연주곡에는 가수 문구를 넣지 않는다", () => {
  const direction = pickDirection({ mode: "instrumental", pool: POOL, random: () => 0 });
  assert.equal(direction, "내용 하나. 분위기 하나.");
  assert.equal(direction.includes("보컬"), false);
});

test("칸이 비어 있거나 파일이 깨져 있으면 어디가 문제인지 알려 준다", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "music-automation-pool-"));
  const empty = path.join(dir, "empty.json");
  writeFileSync(empty, JSON.stringify({ content: ["a"], vocal: [], mood: ["b"] }), "utf8");
  assert.throws(() => readDirectionPool(empty), /"vocal"/);

  const broken = path.join(dir, "broken.json");
  writeFileSync(broken, "{ not json", "utf8");
  assert.throws(() => readDirectionPool(broken), /읽지 못했습니다/);
});
