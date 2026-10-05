export type PageId = "create" | "queue" | "library" | "settings";
export type SongMode = "melody" | "instrumental";
export type OutputFormat = "wav" | "mp3" | "mp4";
export type JobStatus = "queued" | "writing" | "generating" | "processing" | "uploading" | "done" | "failed" | "cancelled";

export interface StyleOption {
  id: string;
  genre: string;
  title: string;
  description: string;
  tags: string[];
  prompt: string;
}

// "inst" is not a language but a vocal-free version of the song. It lives in the same list because
// it is checked, generated and uploaded to its own channel exactly like a language is.
export type SongLanguage = "ko" | "en" | "ja" | "zh" | "inst";

export const SONG_LANGUAGES: readonly SongLanguage[] = ["ko", "en", "ja", "zh", "inst"];

export const LANGUAGE_LABELS: Record<SongLanguage, string> = {
  ko: "한국어",
  en: "영어",
  ja: "일본어",
  zh: "중국어",
  inst: "악기만",
};

export interface SongTranslation {
  language: SongLanguage;
  title: string;
  lyrics: string;
  style: string;
}

/** Step 1 result: everything the form shows before anything is rendered. */
export interface PreparedSong {
  direction: string;
  directionPicked: boolean;
  title: string;
  lyrics: string;
  mode: SongMode;
  styles: StyleOption[];
  /** Which of the candidates the random draw landed on; the rest stay visible for review. */
  selectedStyleIndex: number;
  baseStyle: string;
  languages: SongLanguage[];
  translations: SongTranslation[];
  skipped: { language: SongLanguage; error: string }[];
}

export interface PrepareSongRequest {
  direction: string;
  mode: SongMode;
  languages: SongLanguage[];
}

export interface QueueSongRequest {
  title: string;
  direction: string;
  /** False = make the songs only; upload later from the job card. */
  upload?: boolean;
  lyrics: string;
  baseStyle: string;
  mode: SongMode;
  languages: SongLanguage[];
  translations: SongTranslation[];
  useLora: boolean;
  loraName: string;
  loraStrength: number;
  /** The LoRA chosen for the instrumental track(s); the ordinary LoRA fields above never apply to them. */
  instrumentalLora?: InstrumentalLora;
  refine: boolean;
  postProcess: boolean;
  postProcessPreset: string;
  outputFormat: OutputFormat;
  outputRoot: string;
  /** How many different songs to write: each one gets its own lyrics, its own style and one render. */
  count: number;
  /** True when the app picked the topic itself: every song after the first then gets a fresh random topic. */
  randomDirection?: boolean;
}

export interface QueuedSong {
  language: SongLanguage;
  label: string;
  title: string;
  jobId: string;
}

export interface JobSong {
  sequence: number;
  /** Library id of the song (file name without extension). */
  stem: string;
  path: string;
  fileName: string;
  format: OutputFormat;
  warnings: string[];
  accountId: string;
  accountName: string;
  videoId: string;
  url: string;
  uploadError: string;
  /** Where the album picture came from: a free web photo, ComfyUI or a generated graphic. */
  coverSource: "web" | "comfy" | "graphic" | "";
  /** What became of the local video after a successful upload. */
  localState: "kept" | "moved" | "deleted";
  localError: string;
}

export interface GenerationJob {
  id: string;
  title: string;
  status: JobStatus;
  progress: number;
  count: number;
  completed: number;
  format: OutputFormat;
  mode: SongMode;
  /** Which track this job renders; null only for jobs saved before tracks existed. */
  language: SongLanguage | null;
  createdAt: string;
  songs: JobSong[];
  uploads: number;
  accountName: string;
  error: string;
}

export interface YoutubeAccount {
  id: string;
  /** Which track this channel receives; each track has at most one channel. */
  role: SongLanguage | null;
  name: string;
  channelName: string;
  channelId: string;
  connected: boolean;
}

/** An instrumental ("악기만") LoRA: SongYUE2 installed name and the strength to apply (0-2). */
export interface InstrumentalLora {
  name: string;
  strength: number;
}

/** What the top bar shows about the two servers and the LLM that is answering. */
export interface HealthStatus {
  songyue: boolean;
  llm: boolean;
  /** The provider id that answered last (or would answer first): claude-cli, codex-cli, opencode-cli, ollama... */
  llmProvider?: string;
}

/** The PC's load as SongYUE2 reports it (GPU through nvidia-smi); every part can be missing. */
export interface SystemStats {
  gpu: { name: string; utilization: number | null; vramUsedMb: number | null; vramTotalMb: number } | null;
  cpuPercent: number | null;
  ramUsedMb: number;
  ramTotalMb: number;
  /** What is using the GPU: SongYUE2 making a song, ComfyUI making a picture. */
  activity?: { music: boolean; image: boolean; detail?: string };
}

export interface AppSettings {
  songyueApiUrl: string;
  llmProvider: LlmProviderId;
  llmModel: string;
  llmApiKey: string;
  llmApiKeyStored: boolean;
  llmBaseUrl: string;
  youtubeAccounts: YoutubeAccount[];
  youtubePrivacyStatus: "private" | "unlisted" | "public";
  /** What to do with a song's video once it is on YouTube. */
  afterUpload: AfterUploadAction;
  moveFolder: string;
  /** Upload every video with YouTube's "AI use" label. */
  youtubeAiDisclosure: boolean;
  /** Notify subscribers of each new upload (off: a batch of tracks does not send a burst of notifications). */
  youtubeNotifySubscribers: boolean;
  outputRoot: string;
  /** SongYUE2 names of the LoRAs an instrumental song can use; the first is the default choice. The strength is picked per run. */
  instrumentalLoras: string[];
}

export type AfterUploadAction = "keep" | "move" | "delete";

export type LlmProviderId =
  | "none"
  | "ollama"
  | "claude-cli"
  | "codex-cli"
  | "opencode-cli"
  | "openai"
  | "anthropic"
  | "google"
  | "openai-compatible";

export interface CliStatus {
  command: string;
  available: boolean;
  version: string;
}

export interface LlmStatus {
  provider: string;
  clis: Partial<Record<"claude-cli" | "codex-cli" | "opencode-cli", CliStatus>>;
}

export interface LibrarySong {
  id: string;
  stem: string;
  fileName: string;
  path: string;
  format: string;
  title: string;
  lyrics: string;
  style: string;
  dateStamp: string;
  serial: number;
  modifiedAt: string | null;
  size: number | null;
  audioUrl: string;
  /** Which track the song is (read back from its lyric): decides the YouTube channel it goes to. */
  track: SongLanguage;
  /** The YouTube video this song was uploaded as, or null if it has not been uploaded. */
  upload: LibraryUpload | null;
  /** True when the song has been moved to the archive folder after uploading. */
  archived: boolean;
  /** The folder the song's files are in. */
  root: string;
}

export interface LibraryUpload {
  videoId: string;
  url: string;
  accountLabel: string;
  role: SongLanguage;
  title: string;
  uploadedAt: string;
}

export interface Library {
  outputRoot: string;
  archiveRoot: string;
  songs: LibrarySong[];
}

export interface FolderEntry {
  name: string;
  isDirectory: boolean;
}

export interface FolderShortcut {
  label: string;
  path: string;
}

export interface FolderListing {
  path: string;
  parent: string | null;
  entries: FolderEntry[];
  shortcuts: FolderShortcut[];
  error?: string;
}
