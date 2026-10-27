import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { normalizeRetentionDays } from "./retention.mjs";
import { normalizeCoverModel } from "./cover-art.mjs";
import { fileURLToPath } from "node:url";
import { envValue, loadEnvFile } from "../env.mjs";
import { AFTER_UPLOAD_ACTIONS } from "./after-upload.mjs";
import { INSTRUMENTAL_LORA } from "../songyue/request.mjs";
import { normalizeInstructionSettings } from "./instruction.mjs";
import { DEFAULT_SCHEDULE, normalizeSchedule } from "./scheduler.mjs";

// Loaded here as well as in index.mjs because DEFAULT_SETTINGS is built while this module is being
// imported, which is before index.mjs's body runs. loadEnvFile is idempotent, so running it from
// both places is harmless.
loadEnvFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".."));

// The LoRAs an instrumental ("악기만") song can use, as SongYUE2 installed names. Only the kinds are stored here;
// the strength is chosen per run on the create page. The first entry is the default choice there.
export const DEFAULT_INSTRUMENTAL_LORAS = Object.freeze([INSTRUMENTAL_LORA.name, "instrumental"]);

export const DEFAULT_SETTINGS = Object.freeze({
  version: 1,
  songYueApiUrl: envValue(process.env, "SONGYUE2_API_URL", "SONGYUE_API_URL") || "http://127.0.0.1:4311",
  // Empty means "use the platform Downloads\Music-Automation default". Stored so the setting page
  // can offer a working folder as a starting point instead of a blank field.
  outputRoot: "",
  instrumentalLoras: DEFAULT_INSTRUMENTAL_LORAS,
  // What a song is drawn from: the season, and for each list (style, vocal, mood, genre, album look) its file name and
  // the request and count last used to write it.
  instruction: normalizeInstructionSettings(),
  // Daily automatic batch: make `count` songs at `time` and upload them.
  schedule: DEFAULT_SCHEDULE,
  llm: {
    provider: "none",
    endpoint: "",
    model: "",
    apiKeyEnv: ""
  },
  youtube: {
    privacyStatus: "private",
    categoryId: "10",
    // What happens to a song's video once it is on YouTube: keep | move | delete.
    afterUpload: "keep",
    moveFolder: "",
    // How many days of songs, lyrics, styles and jobs to keep; older ones are deleted. -1 keeps everything.
    retentionDays: 3,
    // Deleting only starts once the user has saved the settings with this value in view.
    retentionConfirmed: false,
    // Mark every upload as AI-generated music (YouTube's "AI use" label) and do not notify subscribers of each
    // new video: a batch of tracks would otherwise send them a burst of notifications.
    aiDisclosure: true,
    notifySubscribers: false,
    accounts: []
  }
});

// CLI providers run the command the user is already signed in to, so they need no endpoint or API
// key - only the matching command on PATH.
const PROVIDERS = new Set(["none", "ollama", "anthropic", "openai", "gemini", "claude-cli", "codex-cli", "opencode-cli"]);
const PRIVACY_STATUSES = new Set(["private", "unlisted", "public"]);

// Each upload channel is bound to exactly one song track: the Korean, English and Japanese vocal
// versions and the instrumental-only version each go to their own channel.
export const ACCOUNT_ROLES = Object.freeze(["ko", "en", "ja", "zh", "inst"]);
const ROLE_LABELS = Object.freeze({ ko: "한국어", en: "영어", ja: "일본어", zh: "중국어", inst: "악기만" });

function cleanString(value, fallback = "") {
  return typeof value === "string" ? value.trim() : fallback;
}

function normalizeUrl(value, fallback) {
  const raw = cleanString(value, fallback);
  try {
    const url = new URL(raw);
    if (!new Set(["http:", "https:"]).has(url.protocol)) {
      return fallback;
    }
    return url.toString().replace(/\/$/, "");
  } catch {
    return fallback;
  }
}

function accountId(value, index) {
  const normalized = cleanString(value).replace(/[^a-zA-Z0-9_-]/g, "");
  return normalized || `youtube-${index + 1}`;
}

// A missing list means "never configured" and gets the defaults; a list that is present is kept as typed,
// minus blank names and repeats, and never ends up empty because an instrumental song must use one.
// Entries saved as { name, strength } by an earlier version are read back as just their name.
function normalizeInstrumentalLoras(value) {
  if (!Array.isArray(value)) return [...DEFAULT_INSTRUMENTAL_LORAS];
  const names = [];
  for (const item of value) {
    const name = cleanString(typeof item === "string" ? item : item?.name).slice(0, 200);
    if (name && !names.includes(name)) names.push(name);
    if (names.length >= 20) break;
  }
  return names.length ? names : [...DEFAULT_INSTRUMENTAL_LORAS];
}

export function normalizeSettings(input = {}) {
  const llmInput = input.llm && typeof input.llm === "object" ? input.llm : {};
  const youtubeInput = input.youtube && typeof input.youtube === "object" ? input.youtube : {};
  const provider = PROVIDERS.has(llmInput.provider) ? llmInput.provider : DEFAULT_SETTINGS.llm.provider;
  const rawAccounts = Array.isArray(youtubeInput.accounts) ? youtubeInput.accounts : [];
  const seen = new Set();
  const seenRoles = new Set();
  const accounts = [];

  rawAccounts.forEach((item, index) => {
    if (!item || typeof item !== "object") return;
    const id = accountId(item.id, index);
    if (seen.has(id)) return;
    seen.add(id);
    // One channel per role: a second account claiming a role that is already taken loses the role.
    const role = ACCOUNT_ROLES.includes(item.role) && !seenRoles.has(item.role) ? item.role : null;
    if (role) seenRoles.add(role);
    accounts.push({
      id,
      role,
      label: cleanString(item.label, `YouTube 계정 ${index + 1}`),
      channelId: cleanString(item.channelId),
      // The playlist every video of this channel is added to after it is uploaded; empty means none.
      playlistId: cleanString(item.playlistId),
      playlistTitle: cleanString(item.playlistTitle),
      clientIdEnv: cleanString(item.clientIdEnv),
      clientSecretEnv: cleanString(item.clientSecretEnv),
      refreshTokenEnv: cleanString(item.refreshTokenEnv)
    });
  });

  // Settings saved before roles existed have accounts with no role at all. The first channel was the
  // Korean one, so it keeps working instead of silently stopping uploads.
  if (accounts.length && !accounts.some((account) => account.role)) accounts[0].role = "ko";

  return {
    version: 1,
    songYueApiUrl: normalizeUrl(input.songYueApiUrl, DEFAULT_SETTINGS.songYueApiUrl),
    outputRoot: cleanString(input.outputRoot, DEFAULT_SETTINGS.outputRoot),
    instrumentalLoras: normalizeInstrumentalLoras(input.instrumentalLoras),
    instruction: normalizeInstructionSettings(input.instruction),
    schedule: normalizeSchedule(input.schedule),
    // The ComfyUI model that makes the album picture: auto, zimage, krea2 or qwen21.
    coverModel: normalizeCoverModel(input.coverModel),
    llm: {
      provider,
      endpoint: cleanString(llmInput.endpoint),
      model: cleanString(llmInput.model),
      apiKeyEnv: cleanString(llmInput.apiKeyEnv)
    },
    youtube: {
      privacyStatus: PRIVACY_STATUSES.has(youtubeInput.privacyStatus)
        ? youtubeInput.privacyStatus
        : DEFAULT_SETTINGS.youtube.privacyStatus,
      categoryId: cleanString(youtubeInput.categoryId, DEFAULT_SETTINGS.youtube.categoryId),
      afterUpload: AFTER_UPLOAD_ACTIONS.includes(youtubeInput.afterUpload) ? youtubeInput.afterUpload : DEFAULT_SETTINGS.youtube.afterUpload,
      moveFolder: cleanString(youtubeInput.moveFolder),
      retentionDays: normalizeRetentionDays(youtubeInput.retentionDays),
      retentionConfirmed: youtubeInput.retentionConfirmed === true,
      aiDisclosure: typeof youtubeInput.aiDisclosure === "boolean" ? youtubeInput.aiDisclosure : DEFAULT_SETTINGS.youtube.aiDisclosure,
      notifySubscribers: typeof youtubeInput.notifySubscribers === "boolean" ? youtubeInput.notifySubscribers : DEFAULT_SETTINGS.youtube.notifySubscribers,
      accounts
    }
  };
}

function extractSecrets(input = {}) {
  const llm = input.llm && typeof input.llm === "object" ? input.llm : {};
  const youtube = input.youtube && typeof input.youtube === "object" ? input.youtube : {};
  const accounts = Array.isArray(youtube.accounts) ? youtube.accounts : [];
  const youtubeAccounts = {};

  accounts.forEach((account, index) => {
    if (!account || typeof account !== "object") return;
    const id = accountId(account.id, index);
    const secrets = {
      clientId: cleanString(account.clientId),
      clientSecret: cleanString(account.clientSecret),
      refreshToken: cleanString(account.refreshToken)
    };
    if (Object.values(secrets).some(Boolean)) youtubeAccounts[id] = secrets;
  });

  return {
    llmApiKey: cleanString(llm.apiKey),
    youtubeAccounts
  };
}

function mergeSecrets(publicSettings, secrets = {}, env = process.env) {
  const settings = structuredClone(publicSettings);
  const envKey = settings.llm.apiKeyEnv;
  settings.llm.apiKey = (envKey && env[envKey]) || cleanString(secrets.llmApiKey);
  settings.youtube.accounts = settings.youtube.accounts.map((account) => {
    const stored = secrets.youtubeAccounts?.[account.id] ?? {};
    return {
      ...account,
      clientId: (account.clientIdEnv && env[account.clientIdEnv]) || cleanString(stored.clientId),
      clientSecret: (account.clientSecretEnv && env[account.clientSecretEnv]) || cleanString(stored.clientSecret),
      refreshToken: (account.refreshTokenEnv && env[account.refreshTokenEnv]) || cleanString(stored.refreshToken)
    };
  });
  return settings;
}

async function readJson(filePath, fallback) {
  try {
    return JSON.parse(await readFile(filePath, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return fallback;
    throw new Error(`설정 파일을 읽지 못했습니다: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function atomicWriteJson(filePath, value, mode) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode });
  await rename(temporaryPath, filePath);
  if (mode) await chmod(filePath, mode).catch(() => undefined);
}

export class SettingsService {
  constructor({
    settingsPath = path.resolve(process.cwd(), "data/runtime/settings.json"),
    secretsPath = path.resolve(process.cwd(), "data/runtime/secrets.json"),
    env = process.env
  } = {}) {
    this.settingsPath = settingsPath;
    this.secretsPath = secretsPath;
    this.env = env;
  }

  async load() {
    const [publicInput, secrets] = await Promise.all([
      readJson(this.settingsPath, DEFAULT_SETTINGS),
      readJson(this.secretsPath, {})
    ]);
    return mergeSecrets(normalizeSettings(publicInput), secrets, this.env);
  }

  async save(input) {
    const publicSettings = normalizeSettings(input);
    const incomingSecrets = extractSecrets(input);
    const existingSecrets = await readJson(this.secretsPath, {});
    const mergedSecrets = {
      llmApiKey: incomingSecrets.llmApiKey || cleanString(existingSecrets.llmApiKey),
      youtubeAccounts: { ...(existingSecrets.youtubeAccounts ?? {}), ...incomingSecrets.youtubeAccounts }
    };

    const activeAccountIds = new Set(publicSettings.youtube.accounts.map((account) => account.id));
    for (const id of Object.keys(mergedSecrets.youtubeAccounts)) {
      if (!activeAccountIds.has(id)) delete mergedSecrets.youtubeAccounts[id];
    }

    await Promise.all([
      atomicWriteJson(this.settingsPath, publicSettings, 0o600),
      atomicWriteJson(this.secretsPath, mergedSecrets, 0o600)
    ]);
    return this.publicView(mergeSecrets(publicSettings, mergedSecrets, this.env));
  }

  publicView(settings) {
    return {
      ...settings,
      llm: {
        ...settings.llm,
        apiKey: undefined,
        hasApiKey: Boolean(settings.llm.apiKey)
      },
      youtube: {
        ...settings.youtube,
        accounts: settings.youtube.accounts.map(({ clientId, clientSecret, refreshToken, ...account }) => ({
          ...account,
          hasOAuthCredentials: Boolean(clientId && clientSecret && refreshToken)
        }))
      }
    };
  }

  // Adds or updates a single YouTube account together with its OAuth secrets. Used by the OAuth
  // callback, which learns one channel at a time and must not disturb the LLM settings, the
  // SongYUE2 URL, or the other accounts already linked.
  async upsertYoutubeAccount(publicAccount = {}, secrets = {}) {
    const current = await this.load();
    const id = accountId(publicAccount.id, current.youtube.accounts.length);
    const role = ACCOUNT_ROLES.includes(publicAccount.role) ? publicAccount.role : null;
    // Linking a channel to a role replaces whatever channel held that role before.
    const accounts = current.youtube.accounts
      .filter((account) => account.id !== id && !(role && account.role === role))
      .concat({
        ...publicAccount,
        id,
        role,
        label: cleanString(publicAccount.label, ROLE_LABELS[role] ?? `YouTube 계정 ${current.youtube.accounts.length + 1}`),
        channelId: cleanString(publicAccount.channelId)
      });

    const publicSettings = normalizeSettings({
      songYueApiUrl: current.songYueApiUrl,
      outputRoot: current.outputRoot,
      instrumentalLoras: current.instrumentalLoras,
      instruction: current.instruction,
      schedule: current.schedule,
      coverModel: current.coverModel,
      llm: current.llm,
      youtube: { ...current.youtube, accounts }
    });

    const existingSecrets = await readJson(this.secretsPath, {});
    const mergedSecrets = {
      ...existingSecrets,
      youtubeAccounts: {
        ...(existingSecrets.youtubeAccounts ?? {}),
        [id]: {
          clientId: cleanString(secrets.clientId) || cleanString(current.youtube.accounts.find((a) => a.id === id)?.clientId),
          clientSecret: cleanString(secrets.clientSecret) || cleanString(current.youtube.accounts.find((a) => a.id === id)?.clientSecret),
          refreshToken: cleanString(secrets.refreshToken) || cleanString(current.youtube.accounts.find((a) => a.id === id)?.refreshToken)
        }
      }
    };

    await Promise.all([
      atomicWriteJson(this.settingsPath, publicSettings, 0o600),
      atomicWriteJson(this.secretsPath, mergedSecrets, 0o600)
    ]);
    return this.load();
  }
}

export function accountForRole(settings, role) {
  return (settings?.youtube?.accounts ?? []).find(
    (account) => account.role === role && account.clientId && account.clientSecret && account.refreshToken
  );
}
