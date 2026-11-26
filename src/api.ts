import type {
  AppSettings,
  FolderListing,
  GenerationJob,
  Library,
  LlmStatus,
  PreparedSong,
  PrepareSongRequest,
  QueuedSong,
  QueueSongRequest,
  SongLanguage,
  StyleOption, HealthStatus, SystemStats, InstructionGenerateResult, InstructionKind, InstructionSettings, InstructionStatus, YoutubePlaylist, YoutubeChannelStats, RetentionPreview, CoverModelStatus } from "./types";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, {
    headers: { "Content-Type": "application/json", ...init?.headers },
    ...init,
  });
  if (!response.ok) {
    // The API always answers with {"error": "..."}; surfacing that Korean message beats a bare
    // status code, so parse it when possible and fall back to the raw body.
    const body = await response.text();
    let message = body;
    try {
      message = (JSON.parse(body) as { error?: string }).error ?? body;
    } catch {
      // Not JSON - show the raw text.
    }
    throw new Error(message || `요청에 실패했습니다. (${response.status})`);
  }
  return response.json() as Promise<T>;
}

export const api = {
  health: () => request<HealthStatus>("/health"),
  getSystemStats: () => request<SystemStats | { unavailable: true }>("/system/stats"),
  getInstruction: () => request<InstructionStatus>("/instruction"),
  getInstructionItems: (kind: InstructionKind) => request<{ kind: InstructionKind; items: string[] }>(`/instruction/${kind}/items`),
  // The page sends its instruction form as it stands, so what was typed in the other lists is saved along with this one.
  generateInstruction: (kind: InstructionKind, body: { text: string; count: number; file: string; instruction: InstructionSettings }) =>
    request<InstructionGenerateResult>(`/instruction/${kind}/generate`, { method: "POST", body: JSON.stringify(body) }),
  getAdapters: () => request<{ adapters: { name: string; displayName: string; stage: string }[]; unavailable?: boolean }>("/songyue/adapters"),
  generateLyrics: (direction: string, mode: string) =>
    request<{ lyrics: string; title: string; styles: StyleOption[] }>("/lyrics/generate", {
      method: "POST",
      body: JSON.stringify({ direction, mode }),
    }),
  generateStyles: (direction: string, lyrics: string, mode: string, title = "") =>
    request<{ title: string; styles: StyleOption[] }>("/styles/generate", {
      method: "POST",
      body: JSON.stringify({ direction, lyrics, mode, title }),
    }),
  llmStatus: () => request<LlmStatus>("/llm/status"),
  getLibrary: () => request<Library>("/library"),
  hideAllSongs: () => request<{ hidden: number }>("/library/hide-all", { method: "POST" }),
  purgeAllSongs: () => request<{ deleted: number; failed: number }>("/library/purge-all", { method: "POST" }),
  showAllSongs:() => request<{ hidden: number }>("/library/show-all", { method: "POST" }),
  updateSong: (id: string, patch: { title?: string; lyrics?: string; style?: string }) =>
    request<{ id: string; title: string; lyrics: string; style: string }>(`/library/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(patch) }),
  uploadSongToYoutube: (id: string) =>
    request<{ videoId: string; url: string; accountLabel: string; track: SongLanguage; localState: "kept" | "moved" | "deleted"; localError: string }>(
      `/library/${encodeURIComponent(id)}/upload`,
      { method: "POST" },
    ),
  regenerateSong: (id: string) =>
    request<{ job: GenerationJob }>(`/library/${encodeURIComponent(id)}/regenerate`, { method: "POST" }),
  recoverCover: (id: string) =>
    request<{ id: string; source: "web" | "comfy" | "graphic" }>(`/library/${encodeURIComponent(id)}/cover`, { method: "POST" }),
  deleteSong: (id: string) =>
    request<{ id: string; removed: string[]; outputRoot: string }>(`/library/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  prepareSong: (payload: PrepareSongRequest) =>
    request<PreparedSong>("/songs/prepare", { method: "POST", body: JSON.stringify(payload) }),
  queueSong: (payload: QueueSongRequest) =>
    request<{ songs: QueuedSong[]; skipped: { language: SongLanguage; error: string }[] }>("/songs/queue", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getJobs: () => request<{ jobs: GenerationJob[] }>("/jobs"),
  cancelJob: (id: string) => request<{ job: GenerationJob }>(`/jobs/${encodeURIComponent(id)}/cancel`, { method: "POST" }),
  uploadJob: (id: string) => request<{ job: GenerationJob }>(`/jobs/${encodeURIComponent(id)}/upload`, { method: "POST" }),
  clearFinishedJobs: () => request<{ removed: number }>("/jobs/clear-finished", { method: "POST" }),
  retryFailedJobs: () => request<{ retried: number }>("/jobs/retry-failed", { method: "POST" }),
  getCoverModels: () => request<CoverModelStatus>("/cover-models"),
  getRetention: (days: number) => request<RetentionPreview>(`/retention?days=${encodeURIComponent(String(days))}`),
  deleteJob: (id: string) => request<{ id: string }>(`/jobs/${encodeURIComponent(id)}`, { method: "DELETE" }),
  openJobFolder: (id: string) => request<{ folder: string }>(`/jobs/${encodeURIComponent(id)}/open-folder`, { method: "POST" }),
  retryJob: (id: string) => request<{ job: GenerationJob }>(`/jobs/${encodeURIComponent(id)}/retry`, { method: "POST" }),
  browseFolder: (path?: string) =>
    request<FolderListing>(`/browse${path ? `?path=${encodeURIComponent(path)}` : ""}`),
  getSettings: () => request<AppSettings>("/settings"),
  saveSettings: (settings: AppSettings) =>
    request<AppSettings>("/settings", { method: "PUT", body: JSON.stringify(settings) }),
  getYoutubePlaylists: (accountId: string) =>
    request<{ playlists: YoutubePlaylist[] }>(`/youtube/playlists?accountId=${encodeURIComponent(accountId)}`),
  getYoutubeStats: (accountId: string, days: number) =>
    request<{ channels: YoutubeChannelStats[] }>(`/youtube/stats?accountId=${encodeURIComponent(accountId)}&days=${days}`),
  connectYoutube: (role: SongLanguage) =>
    request<{ authorizationUrl: string }>("/youtube/authorize", { method: "POST", body: JSON.stringify({ role }) }),
  removeYoutube: (accountId: string) => request<AppSettings>(`/youtube/accounts/${accountId}`, { method: "DELETE" }),
};
