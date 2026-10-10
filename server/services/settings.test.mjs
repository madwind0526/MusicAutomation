import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SettingsService, accountForRole, normalizeSettings } from "./settings.mjs";

test("공개 설정과 비밀값을 별도 파일에 저장한다", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "music-automation-settings-"));
  const settingsPath = path.join(directory, "settings.json");
  const secretsPath = path.join(directory, "secrets.json");
  const service = new SettingsService({ settingsPath, secretsPath, env: {} });
  const publicView = await service.save({
    songYueApiUrl: "http://127.0.0.1:4311/",
    llm: { provider: "anthropic", model: "test-model", apiKey: "secret-key" },
    youtube: {
      accounts: [{ id: "main", label: "메인", role: "ko", clientId: "client", clientSecret: "secret", refreshToken: "refresh" }]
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

test("채널은 언어당 하나만 연결되고 같은 언어의 두 번째 계정은 역할을 잃는다", () => {
  const settings = normalizeSettings({
    youtube: { accounts: [{ id: "a", role: "en" }, { id: "b", role: "en" }, { id: "c", role: "ja" }] },
  });
  assert.deepEqual(settings.youtube.accounts.map((account) => account.role), ["en", null, "ja"]);
});

test("역할이 없던 예전 설정은 첫 계정을 한국어 채널로 이어받는다", () => {
  const settings = normalizeSettings({ youtube: { accounts: [{ id: "old-1" }, { id: "old-2" }] } });
  assert.deepEqual(settings.youtube.accounts.map((account) => account.role), ["ko", null]);
});

test("언어에 맞는 계정만 골라 준다", () => {
  const settings = {
    youtube: {
      accounts: [
        { id: "ko", role: "ko", clientId: "c", clientSecret: "s", refreshToken: "r" },
        { id: "en", role: "en", clientId: "c", clientSecret: "s", refreshToken: "" },
      ],
    },
  };
  assert.equal(accountForRole(settings, "ko").id, "ko");
  // A channel that has not finished OAuth cannot upload, so it counts as not connected.
  assert.equal(accountForRole(settings, "en"), undefined);
  assert.equal(accountForRole(settings, "inst"), undefined);
});

test("채널을 연결하면 같은 언어의 이전 채널을 대체한다", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "music-automation-role-"));
  const service = new SettingsService({
    settingsPath: path.join(directory, "settings.json"),
    secretsPath: path.join(directory, "secrets.json"),
    env: {},
  });
  await service.upsertYoutubeAccount({ id: "youtube-1", label: "옛 채널", role: "en" }, { clientId: "c", clientSecret: "s", refreshToken: "r1" });
  const settings = await service.upsertYoutubeAccount({ id: "youtube-2", label: "새 채널", role: "en" }, { clientId: "c", clientSecret: "s", refreshToken: "r2" });
  assert.deepEqual(settings.youtube.accounts.map((account) => account.id), ["youtube-2"]);
  assert.equal(accountForRole(settings, "en").refreshToken, "r2");
});

test("업로드 후 처리는 알 수 없는 값이면 그냥 두기로 돌아간다", () => {
  assert.equal(normalizeSettings({}).youtube.afterUpload, "keep");
  assert.equal(normalizeSettings({ youtube: { afterUpload: "explode" } }).youtube.afterUpload, "keep");
  const moved = normalizeSettings({ youtube: { afterUpload: "move", moveFolder: "  D:/Archive  " } });
  assert.equal(moved.youtube.afterUpload, "move");
  assert.equal(moved.youtube.moveFolder, "D:/Archive");
});

test("Codex CLI 제공자 설정을 유지한다", () => {
  const settings = normalizeSettings({ llm: { provider: "codex-cli", model: "" } });
  assert.equal(settings.llm.provider, "codex-cli");
  assert.equal(settings.llm.model, "");
});

test("instrumental LoRAs default to both installed ones and keep the typed list", () => {
  const defaults = normalizeSettings({});
  assert.deepEqual(defaults.instrumentalLoras, ["instrumental-cot-full-loras-ar_lora_inst_v3abc", "instrumental"]);

  // Only names are kept: blanks and repeats go, and the { name, strength } entries of an older version are read as names.
  const typed = normalizeSettings({ instrumentalLoras: [" my-lora ", "my-lora", "", { name: "old", strength: 0.5 }] });
  assert.deepEqual(typed.instrumentalLoras, ["my-lora", "old"]);

  // An emptied list would leave instrumental songs without a LoRA, so the defaults come back.
  assert.equal(normalizeSettings({ instrumentalLoras: [] }).instrumentalLoras.length, 2);
});

test("YouTube AI 사용 공개는 기본 켜짐, 구독자 알림은 기본 꺼짐이고 저장한 값을 따른다", () => {
  const defaults = normalizeSettings({});
  assert.equal(defaults.youtube.aiDisclosure, true);
  assert.equal(defaults.youtube.notifySubscribers, false);

  const changed = normalizeSettings({ youtube: { aiDisclosure: false, notifySubscribers: true } });
  assert.equal(changed.youtube.aiDisclosure, false);
  assert.equal(changed.youtube.notifySubscribers, true);

  // Anything that is not a boolean falls back to the default instead of being read as true/false.
  const garbage = normalizeSettings({ youtube: { aiDisclosure: "no", notifySubscribers: 1 } });
  assert.equal(garbage.youtube.aiDisclosure, true);
  assert.equal(garbage.youtube.notifySubscribers, false);
});

test("중국어 채널도 트랙 역할로 연결된다", () => {
  const settings = normalizeSettings({ youtube: { accounts: [{ id: "zh-1", role: "zh", label: "중국어" }, { id: "ko-1", role: "ko" }] } });
  // normalizeSettings keeps the role; a channel only counts as linked once it has its credentials.
  assert.equal(settings.youtube.accounts.find((account) => account.id === "zh-1").role, "zh");
  const linked = { youtube: { accounts: settings.youtube.accounts.map((account) => ({ ...account, clientId: "c", clientSecret: "s", refreshToken: "r" })) } };
  assert.equal(accountForRole(linked, "zh")?.id, "zh-1");
  assert.equal(accountForRole(linked, "ko")?.id, "ko-1");
});

test("노래 구성 설정은 기본값을 채우고 저장한 값과 파일 이름을 안전하게 따른다", () => {
  const defaults = normalizeSettings({});
  assert.equal(defaults.instruction.seasonAuto, true);
  assert.deepEqual(defaults.instruction.seasonMonths, { spring: "4-5", summer: "6-8", autumn: "9-11", winter: "12-3" });
  assert.equal(defaults.instruction.items.genre.file, "genre.md");
  assert.equal(defaults.instruction.items.album.count, 30);

  const typed = normalizeSettings({
    instruction: {
      seasonAuto: false,
      seasons: { autumn: true },
      seasonMonths: { winter: "11-2" },
      items: { vocal: { file: "../voices", text: "허스키한 목소리", count: 12 } },
    },
  });
  assert.equal(typed.instruction.seasonAuto, false);
  assert.equal(typed.instruction.seasons.autumn, true);
  assert.equal(typed.instruction.seasons.spring, false);
  assert.equal(typed.instruction.seasonMonths.winter, "11-2");
  assert.equal(typed.instruction.items.vocal.file, "voices.md", "폴더 이동은 막는다");
  assert.equal(typed.instruction.items.vocal.count, 12);
});

test("채널을 연결해도 노래 구성 설정은 그대로 남는다", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "settings-instruction-"));
  const service = new SettingsService({ settingsPath: path.join(dir, "settings.json"), secretsPath: path.join(dir, "secrets.json"), env: {} });
  await service.save({ instruction: { seasonAuto: false, seasons: { winter: true } } });
  await service.upsertYoutubeAccount({ id: "a", role: "ko", label: "한국어" }, { clientId: "c", clientSecret: "s", refreshToken: "r" });
  const loaded = await service.load();
  assert.equal(loaded.instruction.seasonAuto, false);
  assert.equal(loaded.instruction.seasons.winter, true);
});

test("앨범 그림 모델은 알려진 선택만 저장하고 계정을 다시 연결해도 유지된다", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "settings-cover-"));
  const service = new SettingsService({ settingsPath: path.join(dir, "settings.json"), secretsPath: path.join(dir, "secrets.json"), env: {} });
  assert.equal((await service.load()).coverModel, "krea2", "기본은 Krea2");
  assert.equal((await service.save({ coverModel: "qwen21" })).coverModel, "qwen21");
  assert.equal((await service.save({ coverModel: "nonsense" })).coverModel, "krea2");
  await service.save({ coverModel: "krea2" });
  await service.upsertYoutubeAccount({ id: "a1", role: "ko", label: "KO" }, { clientId: "c", clientSecret: "s", refreshToken: "r" });
  assert.equal((await service.load()).coverModel, "krea2", "채널을 다시 연결해도 모델 선택은 그대로다");
});
