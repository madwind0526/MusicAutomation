import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { envValue, loadEnvFile } from "./env.mjs";

function withEnvFile(contents) {
  const root = mkdtempSync(path.join(tmpdir(), "music-automation-env-"));
  if (contents !== null) writeFileSync(path.join(root, ".env"), contents, "utf8");
  return root;
}

test(".env 값이 빈칸과 주석을 무시하고 환경 변수로 채워진다", () => {
  const root = withEnvFile(
    [
      "# SongYUE2",
      "SONGYUE2_API_URL=http://127.0.0.1:5555",
      "",
      "PORT=8123",
      'YOUTUBE_CLIENT_ID="quoted-value"',
      "YOUTUBE_CLIENT_SECRET='single-quoted'",
      "LLM_MODEL=qwen2.5:14b  # inline comment",
      "not a pair",
      "=missing-key",
    ].join("\n"),
  );
  const env = {};
  const result = loadEnvFile(root, env);

  assert.equal(result.loaded, true);
  assert.equal(env.SONGYUE2_API_URL, "http://127.0.0.1:5555");
  assert.equal(env.PORT, "8123");
  assert.equal(env.YOUTUBE_CLIENT_ID, "quoted-value");
  assert.equal(env.YOUTUBE_CLIENT_SECRET, "single-quoted");
  assert.equal(env.LLM_MODEL, "qwen2.5:14b");
  assert.deepEqual(Object.keys(env).sort(), [
    "LLM_MODEL",
    "PORT",
    "SONGYUE2_API_URL",
    "YOUTUBE_CLIENT_ID",
    "YOUTUBE_CLIENT_SECRET",
  ]);
});

test(".env 없이 시작해도 예외가 나지 않는다", () => {
  const root = withEnvFile(null);
  const env = {};
  const result = loadEnvFile(root, env);
  assert.equal(result.loaded, false);
  assert.deepEqual(env, {});
});

test("이미 있는 환경 변수는 .env 로 덮어쓰지 않는다", () => {
  const root = withEnvFile("PORT=8123\n");
  const env = { PORT: "9999" };
  loadEnvFile(root, env);
  assert.equal(env.PORT, "9999", "실제 환경 변수가 .env 보다 우선한다");
});

test("envValue 는 처음 비어 있지 않은 이름을 선택한다", () => {
  const env = { SONGYUE_API_URL: "  ", SONGYUE2_API_URL: "http://127.0.0.1:4311" };
  assert.equal(envValue(env, "SONGYUE_API_URL", "SONGYUE2_API_URL"), "http://127.0.0.1:4311");
  assert.equal(envValue(env, "MISSING"), "");
});
