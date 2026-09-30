import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SettingsService } from "./settings.mjs";

test("공개 설정과 비밀값을 별도 파일에 저장한다", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "music-automation-settings-"));
  const settingsPath = path.join(directory, "settings.json");
  const secretsPath = path.join(directory, "secrets.json");
  const service = new SettingsService({ settingsPath, secretsPath, env: {} });
  const publicView = await service.save({
    songYueApiUrl: "http://127.0.0.1:4311/",
    llm: { provider: "anthropic", model: "test-model", apiKey: "secret-key" },
    youtube: {
      accounts: [{ id: "main", label: "메인", selected: true, clientId: "client", clientSecret: "secret", refreshToken: "refresh" }]
    }
  });
  const publicFile = await readFile(settingsPath, "utf8");
  const secretFile = await readFile(secretsPath, "utf8");
  assert.equal(publicFile.includes("secret-key"), false);
  assert.equal(secretFile.includes("secret-key"), true);
  assert.equal(publicView.llm.hasApiKey, true);
  assert.equal(publicView.youtube.accounts[0].hasOAuthCredentials, true);
  const loaded = await service.load();
  assert.equal(loaded.llm.apiKey, "secret-key");
  assert.equal(loaded.youtube.accounts[0].refreshToken, "refresh");
});
