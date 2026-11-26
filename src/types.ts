export type PageId = "create" | "queue" | "library" | "youtube" | "settings";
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
/** How long the sung songs are: normal (full), short (about 2:30) or a share of them short. Instrumentals keep their length. */
export type SongLength = "normal" | "short" | "mixed";

export interface PreparedSong {
  /** True when the lyric was written for a short song. */
  short?: boolean;
  direction: string;
  directionPicked: boolean;
  /** What the instruction lists gave this song; null when the old phrase pool was used. */
  picks: SongPicks | null;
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
  length?: SongLength;
  shortPercent?: number;
  direction: string;
  mode: SongMode;
  languages: SongLanguage[];
}

export interface QueueSongRequest {
  length?: SongLength;
  shortPercent?: number;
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
  /** The choices the lists gave the song on screen, so the songs after it are drawn the same way. */
  picks?: SongPicks | null;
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
  /** The playlist every video uploaded to this channel is added to; empty means none. */
  playlistId: string;
  playlistTitle: string;
  connected: boolean;
}

export interface YoutubePlaylist {
  id: string;
  title: string;
  count: number;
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

/** The lists a song is drawn from: what it is about, who sings, how it feels, its genre and the look of its album. */
export type InstructionKind = "style" | "vocal" | "mood" | "genre" | "album";
export const INSTRUCTION_KINDS: readonly InstructionKind[] = ["style", "vocal", "mood", "genre", "album"];
export const INSTRUCTION_LABELS: Record<InstructionKind, string> = {
  style: "노래 스타일",
  vocal: "보컬",
  mood: "분위기",
  genre: "장르",
  album: "앨범 화풍",
};

export type Season = "spring" | "summer" | "autumn" | "winter";
export const SEASONS: readonly Season[] = ["spring", "summer", "autumn", "winter"];
export const SEASON_LABELS: Record<Season, string> = { spring: "봄", summer: "여름", autumn: "가을", winter: "겨울" };

export interface InstructionItemSettings {
  /** The markdown file in the instruction folder. */
  file: string;
  /** What was last asked for when the list was written; empty means the model chose. */
  text: string;
  count: number;
}

export interface InstructionSettings {
  /** Auto: the season follows today's month. Otherwise the checked seasons are the choices. */
  seasonAuto: boolean;
  seasons: Record<Season, boolean>;
  /** The months of each season, e.g. "4-5" or "12-3" (December to March). */
  seasonMonths: Record<Season, string>;
  items: Record<InstructionKind, InstructionItemSettings>;
}

export const DEFAULT_INSTRUCTION_SETTINGS: InstructionSettings = {
  seasonAuto: true,
  seasons: { spring: false, summer: false, autumn: false, winter: false },
  seasonMonths: { spring: "4-5", summer: "6-8", autumn: "9-11", winter: "12-3" },
  items: {
    style: { file: "style.md", text: "", count: 20 },
    vocal: { file: "vocal.md", text: "", count: 20 },
    mood: { file: "mood.md", text: "", count: 20 },
    genre: { file: "genre.md", text: "", count: 20 },
    album: { file: "album.md", text: "", count: 30 },
  },
};

export interface InstructionStatus {
  directory: string;
  kinds: { kind: InstructionKind; label: string; file: string; count: number; preview: string[] }[];
  today: { month: number; autoSeason: Season | null; autoSeasonLabel: string };
}

export interface InstructionGenerateResult {
  /** Set when the list was made from the pictures in the reference folder: how many, and how many were looked at this time. */
  pictures?: number;
  analyzed?: number;
  /** How many of the pictures were read from the prompt stored in the file instead of being looked at. */
  fromPrompts?: number;
  kind: InstructionKind;
  file: string;
  count: number;
  requested: number;
  shortBy: number;
  items: string[];
}

/** What the lists gave one song; sent back to the server with the queue request. */
export interface SongPicks {
  style?: string;
  vocal?: string;
  mood?: string;
  genre?: string;
  album?: string;
  season?: string;
  seasonLabel?: string;
  seasonSource?: string | null;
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
  /** The ComfyUI model that makes the album picture. */
  coverModel: CoverModelChoice;
  /** Days of songs and jobs to keep; older ones are deleted. -1 keeps everything. */
  retentionDays: number;
  /** False until the settings were saved once: nothing is deleted before the user has seen the value. */
  retentionConfirmed: boolean;
  /** Upload every video with YouTube's "AI use" label. */
  youtubeAiDisclosure: boolean;
  /** Notify subscribers of each new upload (off: a batch of tracks does not send a burst of notifications). */
  youtubeNotifySubscribers: boolean;
  outputRoot: string;
  /** SongYUE2 names of the LoRAs an instrumental song can use; the first is the default choice. The strength is picked per run. */
  instrumentalLoras: string[];
  /** The season and the style, vocal, mood, genre and album lists a random song is drawn from. */
  instruction: InstructionSettings;
  /** Daily automatic batch: make `count` songs at `time` (HH:MM) and upload them. */
  schedule: { enabled: boolean; time: string; count: number };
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
  /** Play time in seconds; null when ffmpeg is missing or the file cannot be read. */
  durationSec: number | null;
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
  /** Songs cleared from the list that are still on disk. */
  hiddenCount?: number;
  songs: LibrarySong[];
}

export type CoverModelChoice = "zimage" | "krea2" | "qwen21";

export interface CoverModelStatus {
  comfyRunning: boolean;
  models: { id: CoverModelChoice; label: string; available: boolean; reason: string }[];
}

export interface RetentionPreview {
  days: number;
  confirmed: boolean;
  /** Songs and jobs that the value would delete right now. */
  songs: number;
  /** Of those songs, the ones that never reached YouTube. */
  notUploaded: number;
  jobs: number;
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

export interface YoutubeDailyPoint {
  date: string;
  views: number;
  minutes: number;
  subscribers: number;
}

export interface YoutubeChannelStats {
  accountId: string;
  name: string;
  /** Set when this channel could not be read; the other fields are then absent. */
  error: string;
  channelTitle?: string;
  totals?: { subscribers: number | null; views: number; videos: number; minutes: number | null };
  daily?: YoutubeDailyPoint[];
  topVideos?: { id: string; title: string; views: number; minutes: number }[];
  /** "scope" = linked before analytics was requested, "api-disabled" = API off in Google Cloud. */
  analyticsError?: string;
}
