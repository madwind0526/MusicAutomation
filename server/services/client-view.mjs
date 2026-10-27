// Translators between the flat JSON contract the browser speaks (src/types.ts) and the nested
// shapes the server services persist. Keeping the two apart means a change to the on-disk settings
// layout never has to ripple into the React components.

const PROVIDER_TO_SERVER = {
  none: "none",
  ollama: "ollama",
  openai: "openai",
  anthropic: "anthropic",
  google: "gemini",
  "openai-compatible": "openai",
  // CLI providers keep their own id on both sides - no translation needed.
  "claude-cli": "claude-cli",
  "codex-cli": "codex-cli",
  "opencode-cli": "opencode-cli",
};

function trimOrEmpty(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function toClientSettings(settings, env = process.env) {
  return {
    songyueApiUrl: settings.songYueApiUrl,
    llmProvider: settings.llm.provider,
    llmModel: settings.llm.model,
    coverModel: settings.coverModel ?? "krea2",
    llmApiKey: "",
    llmApiKeyStored: Boolean(settings.llm.apiKey),
    llmBaseUrl: settings.llm.endpoint,
    youtubeAccounts: settings.youtube.accounts.map((account) => ({
      id: account.id,
      role: account.role,
      name: account.label,
      channelName: account.channelTitle || account.label,
      channelId: account.channelId,
      playlistId: account.playlistId ?? "",
      playlistTitle: account.playlistTitle ?? "",
      connected: Boolean(account.hasOAuthCredentials ?? (account.clientId && account.refreshToken)),
    })),
    youtubePrivacyStatus: settings.youtube.privacyStatus,
    afterUpload: settings.youtube.afterUpload,
    moveFolder: settings.youtube.moveFolder,
    retentionDays: settings.youtube.retentionDays,
    retentionConfirmed: settings.youtube.retentionConfirmed === true,
    youtubeAiDisclosure: settings.youtube.aiDisclosure,
    youtubeNotifySubscribers: settings.youtube.notifySubscribers,
    // The stored value wins so the settings page reflects what was actually saved; the env var is
    // only the initial default when nothing has been chosen yet.
    outputRoot: settings.outputRoot || env.MUSIC_OUTPUT_ROOT || "",
    instrumentalLoras: [...settings.instrumentalLoras],
    instruction: settings.instruction,
    schedule: settings.schedule,
  };
}

export function fromClientSettings(input = {}) {
  const accounts = Array.isArray(input.youtubeAccounts) ? input.youtubeAccounts : [];
  return {
    songYueApiUrl: input.songyueApiUrl,
    outputRoot: input.outputRoot,
    instrumentalLoras: input.instrumentalLoras,
    instruction: input.instruction,
    schedule: input.schedule,
    coverModel: input.coverModel,
    llm: {
      provider: PROVIDER_TO_SERVER[input.llmProvider] ?? "none",
      endpoint: input.llmBaseUrl,
      model: input.llmModel,
      apiKey: input.llmApiKey,
    },
    youtube: {
      privacyStatus: input.youtubePrivacyStatus,
      afterUpload: input.afterUpload,
      moveFolder: input.moveFolder,
      retentionDays: input.retentionDays,
      // Saving the settings page is the user confirming the value that is on screen.
      retentionConfirmed: true,
      aiDisclosure: input.youtubeAiDisclosure,
      notifySubscribers: input.youtubeNotifySubscribers,
      categoryId: "10",
      accounts: accounts.map((account) => ({
        id: account.id,
        role: account.role,
        label: trimOrEmpty(account.channelName) || trimOrEmpty(account.name) || account.id,
        channelId: trimOrEmpty(account.channelId),
        playlistId: trimOrEmpty(account.playlistId),
        playlistTitle: trimOrEmpty(account.playlistTitle),
      })),
    },
  };
}

const STATUS_MAP = {
  queued: "queued",
  running: "generating",
  // The job manager flips back to "uploading" between a finished render and the next one, so this
  // state is visible in the UI and must not fall through to the queued default.
  uploading: "uploading",
  completed: "done",
  failed: "failed",
  cancelled: "cancelled",
};

function percent(completed, total) {
  if (!total) return 0;
  return Math.max(0, Math.min(100, Math.round((completed / total) * 100)));
}

export function toClientJob(job) {
  const total = job.progress?.total ?? job.results.length;
  const completed = job.progress?.completed ?? job.results.length;
  const songs = job.results.map((result) => ({
    sequence: result.sequence,
    stem: result.stem ?? "",
    path: result.path,
    fileName: result.fileName,
    format: result.format,
    warnings: result.warnings ?? [],
    accountId: result.upload?.accountId ?? "",
    accountName: result.upload?.accountLabel ?? "",
    videoId: result.upload?.videoId ?? "",
    coverSource: result.coverSource ?? "",
    localState: result.localState ?? "kept",
    localError: result.localError ?? "",
    url: result.upload?.url ?? "",
    uploadError: result.upload?.error ?? "",
  }));
  const uploaded = songs.filter((song) => song.videoId);

  return {
    id: job.id,
    title: job.title || job.selectedStyle?.value || "음악 생성 작업",
    status: job.uploadingPending ? "uploading" : STATUS_MAP[job.status] ?? "queued",
    language: job.language ?? null,
    progress: percent(completed, total),
    count: total,
    completed,
    format: job.outputFormat,
    mode: job.mode,
    createdAt: job.createdAt,
    songs,
    uploads: uploaded.length,
    accountName: uploaded.length ? [...new Set(uploaded.map((song) => song.accountName))].join(", ") : "",
    // toPublicError stores the text under "error", not "message".
    error: job.error?.error ?? job.error?.message ?? (job.status === "cancelled" ? "사용자가 작업을 취소했습니다." : ""),
  };
}

export function toClientStyle(style) {
  const prompt = trimOrEmpty(style.prompt);
  return {
    id: style.id,
    genre: style.genre,
    title: style.name,
    description: prompt,
    tags: style.genre ? [style.genre] : [],
    prompt,
  };
}
