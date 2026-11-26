import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { SongYueClient } from "./songyue/client.mjs";
import { SongYueError, toPublicError } from "./songyue/errors.mjs";
import { envValue, loadEnvFile } from "./env.mjs";
import { SongYueJobManager } from "./songyue/job-manager.mjs";
import { createJobStore } from "./songyue/job-store.mjs";
import { allocateOutputPath, defaultOutputRoot, fileDateStamp } from "./songyue/output-path.mjs";
import { writeSongSidecars } from "./songyue/sidecar.mjs";
import { createFallbackLlmClient, generateInstructionItems, generateLyricsAndStyles, generateStylesForLyrics } from "./services/llm.mjs";
import { prepareSong, queueSong } from "./services/auto-song.mjs";
import { DEFAULT_GENRES, INSTRUCTION_KINDS, INSTRUCTION_META, createInstructionService, normalizeInstructionSettings, safeInstructionFileName } from "./services/instruction.mjs";
import { readArtStyles } from "./services/art-style.mjs";
import { CLI_PROVIDERS, isCommandInstalled } from "./services/llm-cli.mjs";
import { ACCOUNT_ROLES, SettingsService, accountForRole } from "./services/settings.mjs";
import { listDirectory } from "./services/browse.mjs";
import { readDirectionPool } from "./services/direction-pool.mjs";
import { readLibrary, deleteLibrarySong } from "./services/library.mjs";
import { withDurations } from "./services/song-duration.mjs";
import { YouTubeUploader, isYouTubeVideoFile } from "./services/youtube.mjs";
import { applyAfterUpload } from "./services/after-upload.mjs";
import { updateLibrarySong } from "./services/library-edit.mjs";
import { uploadLibrarySong, youtubeMetadata } from "./services/library-upload.mjs";
import { createHiddenList } from "./services/library-hidden.mjs";
import { applyRetention, findExpired, normalizeRetentionDays } from "./services/retention.mjs";
import { generateAlbumFromReferences } from "./services/album-reference.mjs";
import { listComfyModels } from "./services/cover-art.mjs";
import { resolveInstrumentalLora } from "./songyue/request.mjs";
import { createUploadRegistry } from "./services/upload-registry.mjs";
import { buildRegenerationRequest, detectTrack } from "./services/regenerate.mjs";
import { buildSongVideo, createVideoComposer, extractAudio } from "./services/song-video.mjs";
import { createAuthorizationUrl, linkYoutubeChannel } from "./services/youtube-oauth.mjs";
import { fetchChannelStats } from "./services/youtube-stats.mjs";
import { createScheduler } from "./services/scheduler.mjs";
import {
  fromClientSettings,
  toClientJob,
  toClientSettings,
  toClientStyle,
} from "./services/client-view.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = loadEnvFile(ROOT);
const PORT = Number(process.env.PORT ?? 4312);
const WEB_DIST = path.join(ROOT, "dist");
const MAX_BODY_BYTES = 1024 * 1024;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
  // Songs served to the library player. Without a real type the <audio> element refuses to play.
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".ogg": "audio/ogg",
  ".mp4": "video/mp4",
};

const settingsService = new SettingsService();
const songYueClient = new SongYueClient({
  // Both spellings are accepted; SONGYUE2_API_URL is what .env.example documents.
  baseUrl: envValue(process.env, "SONGYUE2_API_URL", "SONGYUE_API_URL") || undefined,
});
const youTubeUploader = new YouTubeUploader();

// The instruction lists (style, vocal, mood, genre, album look) live as markdown files in the instruction folder. A new
// install starts them from the old phrase pool, the art style list and a few genres; after that the files are the user's.
function instructionSeeds() {
  let pool = { content: [], vocal: [], mood: [] };
  try {
    pool = readDirectionPool();
  } catch {
    // Without the pool the lists simply start empty and the user writes or generates them.
  }
  return { style: pool.content, vocal: pool.vocal, mood: pool.mood, genre: [...DEFAULT_GENRES], album: readArtStyles() };
}
const instructionService = createInstructionService({ root: ROOT, getSettings: () => settingsService.load(), seeds: instructionSeeds() });
// Which songs are already on YouTube, keyed by file stem, so the library can show it and never upload twice.
const uploadRegistry = createUploadRegistry(path.join(ROOT, "data", "runtime", "uploads.json"));
// Songs the user cleared from the library list; their files are left alone.
const hiddenSongs = createHiddenList(path.join(ROOT, "data", "runtime", "library-hidden.json"));
const libraryUploadsInFlight = new Set();
const pendingAuthorizations = new Map();

function sendJson(response, status, body) {
  const json = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(json),
    "cache-control": "no-store",
  });
  response.end(json);
}

function sendText(response, status, body, type = "text/plain; charset=utf-8") {
  response.writeHead(status, { "content-type": type });
  response.end(body);
}

async function readJsonBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw new SongYueError("요청 데이터가 너무 큽니다.", { code: "REQUEST_TOO_LARGE", status: 413 });
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw new SongYueError("JSON 요청 형식이 올바르지 않습니다.", { code: "INVALID_JSON", status: 400 });
  }
}

// A whole lyric + style generation is one unit, so the fallback client owns the whole unit: if
// Claude CLI fails mid-run the next provider restarts from the top, which is simpler and more
// predictable than trying to resume a half-written song.
// The provider that really answered last, for the top bar: with a fallback chain the one in Settings is not
// always the one doing the work.
let llmLastUsed = null;

function llmClientFor(settings) {
  return createFallbackLlmClient({
    provider: settings.llm.provider,
    endpoint: settings.llm.endpoint,
    model: settings.llm.model,
    apiKey: settings.llm.apiKey,
  }, {
    onFallback: ({ from, to }) => console.warn(`[llm] ${from} 실패, ${to} 로 전환합니다.`),
    onUsed: ({ provider }) => {
      llmLastUsed = { provider, at: Date.now() };
    },
  });
}

// Every track has exactly one channel: Korean, English, Japanese and instrumental-only songs each go
// to the channel linked to that track in Settings. A track whose channel is not linked is still
// generated and saved, it just is not uploaded.
async function resolveUploadAccount(job) {
  const settings = await settingsService.load();
  const role = ACCOUNT_ROLES.includes(job.meta?.language) ? job.meta.language : "ko";
  return accountForRole(settings, role) ?? null;
}

async function uploadSong(result, job, _index, options = {}) {
  // A song made again from the library is listened to first; it is only uploaded when asked for.
  if (job.meta?.noUpload && !options.manual) return null;
  // Audio-only songs stay in the library; only the mp4 video is published.
  if (!isYouTubeVideoFile(result.path)) return null;
  const account = await resolveUploadAccount(job);
  if (!account) return null;

  // The internal job only carries request fields - selectedStyle is a client-view projection, so
  // reading it here would throw and silently fail every upload.
  const style = job.request.style;
  // An instrumental job's lyric is just the "[Instrumental]" marker SongYUE2 needs, which would
  // be the entire video description if it were pasted in.
  const metadata = youtubeMetadata({
    title: job.request.title || result.fileName,
    lyrics: job.request.lyric,
    style,
    instrumental: job.request.mode === "instrumental",
  });
  const { youtube } = await settingsService.load();
  const video = await youTubeUploader.uploadFile({
    account,
    filePath: result.path,
    ...metadata,
    privacyStatus: youtube.privacyStatus,
    aiDisclosure: youtube.aiDisclosure,
    notifySubscribers: youtube.notifySubscribers,
  });
  // Declared out here because the result below reads it whether or not the video got an id.
  let playlist = { added: false, error: "" };
  // Only a video that really reached YouTube may be moved or deleted from this machine.
  if (video.id) {
    playlist = await youTubeUploader.addUploadedToPlaylist({ account, videoId: video.id });
    if (playlist.error) console.warn(`[upload] ${account.label}: ${playlist.error}`);
    await uploadRegistry.record(result.stem, {
      videoId: video.id,
      url: `https://www.youtube.com/watch?v=${video.id}`,
      accountId: account.id,
      accountLabel: account.label,
      role: job.meta?.language ?? "ko",
      title: job.request.title,
      uploadedAt: new Date().toISOString(),
    });
    await applyAfterUpload(result, { ...youtube, title: job.request.title });
  }
  return {
    accountId: account.id,
    accountLabel: account.label,
    videoId: video.id ?? null,
    url: video.id ? `https://www.youtube.com/watch?v=${video.id}` : null,
    playlistError: playlist.error,
  };
}

// Every song gets its own album picture (a free web photo, else ComfyUI, else a graphic) and the
// video is put together here. Without ffmpeg the songs keep SongYUE2's own mp4.
const ffmpegPath = process.env.FFMPEG_PATH || "ffmpeg";
const canComposeVideo = Boolean(process.env.FFMPEG_PATH) || isCommandInstalled("ffmpeg");

function optionalLlmClient(settings) {
  try {
    return llmClientFor(settings);
  } catch {
    return null;
  }
}

const composeSongVideo = createVideoComposer({
  getLlm: async () => optionalLlmClient(await settingsService.load()),
  getComfyModel: async () => (await settingsService.load()).coverModel,
  env: process.env,
  ffmpeg: ffmpegPath,
});

const SERIAL_FILE = path.join(ROOT, "data", "runtime", "serial.json");

// The highest number handed out, and for which day: a number only counts for its own day, because the
// numbers start again at 1 every day.
async function readSerialFloor(dateStamp) {
  try {
    const saved = JSON.parse(await readFile(SERIAL_FILE, "utf8"));
    return saved.date === dateStamp ? Number(saved.last) || 0 : 0;
  } catch {
    return 0;
  }
}

// Song numbers (YYMMDD-1, YYMMDD-2, ...) restart at 1 every day but must never repeat within a day,
// even after a song has been moved out of the output folder: the archive folder is looked at too, and
// the highest number handed out today is remembered on disk.
async function allocateOutput(options) {
  const { youtube } = await settingsService.load();
  const dateStamp = fileDateStamp(options.date ?? new Date());
  const allocated = await allocateOutputPath({
    ...options,
    extraRoots: [youtube.moveFolder].filter(Boolean),
    minSerial: await readSerialFloor(dateStamp),
  });
  await mkdir(path.dirname(SERIAL_FILE), { recursive: true });
  await writeFile(SERIAL_FILE, JSON.stringify({ date: allocated.dateStamp, last: allocated.serial }), "utf8");
  return allocated;
}

const jobManager = new SongYueJobManager({
  client: songYueClient,
  allocateOutput,
  uploadSong,
  composeVideo: canComposeVideo ? composeSongVideo : null,
  // The job manager passes the lyric, style and the chosen candidate index for the current job.
  writeSidecars: ({ folder, stem, lyric, style, title }) => writeSongSidecars({ folder, stem, lyric, style, title }),
  store: createJobStore(path.join(ROOT, "data", "runtime", "jobs.json")),
});

async function syncSongYueUrl(settings) {
  if (settings.songYueApiUrl && settings.songYueApiUrl !== songYueClient.baseUrl) {
    songYueClient.setBaseUrl(settings.songYueApiUrl);
  }
}

/** The folder songs are read from and written to, honouring the saved default. */
async function outputRootFor(settings) {
  return settings.outputRoot || process.env.MUSIC_OUTPUT_ROOT || defaultOutputRoot();
}

async function handleLlmStatus(response) {
  const settings = await settingsService.load();
  const clis = {};
  // Cheap PATH scan only - no subprocess, so this is safe to poll from the settings screen.
  for (const [id, entry] of Object.entries(CLI_PROVIDERS)) {
    clis[id] = { command: entry.command, available: isCommandInstalled(entry.command), version: null };
  }
  sendJson(response, 200, { provider: settings.llm.provider, clis });
}

// The library is the output folder plus the archive folder songs are moved to after uploading, so a
// moved song does not vanish from it. Each song says which one it is in (archived / root).
async function readAllSongs(settings) {
  const outputRoot = await outputRootFor(settings);
  const songs = (await readLibrary({ outputRoot })).songs.map((song) => ({ ...song, archived: false, root: outputRoot }));
  const archiveRoot = settings.youtube.moveFolder;
  if (archiveRoot && path.resolve(archiveRoot) !== path.resolve(outputRoot)) {
    const taken = new Set(songs.map((song) => song.id));
    for (const song of (await readLibrary({ outputRoot: archiveRoot })).songs) {
      if (!taken.has(song.id)) songs.push({ ...song, archived: true, root: archiveRoot });
    }
  }
  songs.sort((a, b) => b.dateStamp.localeCompare(a.dateStamp) || b.serial - a.serial);
  return { outputRoot, archiveRoot: archiveRoot || "", songs };
}

async function handleLibrary(response) {
  const settings = await settingsService.load();
  const { outputRoot, archiveRoot, songs: allSongs } = await readAllSongs(settings);
  const uploads = await uploadRegistry.all();
  const hidden = await hiddenSongs.all();
  const shown = allSongs.filter((song) => !hidden.has(song.stem));
  // Without ffmpeg the play time stays unknown (null) and the card simply shows none.
  const songs = canComposeVideo ? await withDurations(shown, { ffmpeg: ffmpegPath }) : shown.map((song) => ({ ...song, durationSec: null }));
  // The audio src is a same-origin API route so the popup player does not need file:// access.
  sendJson(response, 200, {
    outputRoot,
    archiveRoot,
    // How many songs are cleared from the list but still on disk.
    hiddenCount: allSongs.length - songs.length,
    songs: songs.map((song) => ({
      ...song,
      audioUrl: `/api/library/audio/${encodeURIComponent(song.id)}`,
      track: detectTrack(song),
      upload: uploads[song.stem] ?? null,
    })),
  });
}

// Clears the list: every song shown now is hidden from it. Nothing is deleted - files, uploads and the songs made
// later are untouched, and "show again" brings the hidden ones back.
async function handleLibraryHideAll(response) {
  const settings = await settingsService.load();
  const { songs } = await readAllSongs(settings);
  await hiddenSongs.add(songs.map((song) => song.stem));
  sendJson(response, 200, { hidden: (await hiddenSongs.all()).size });
}

// Deletes every song file for good: the output folder, the archive folder and the ones hidden from the list.
async function handleLibraryPurgeAll(response) {
  const settings = await settingsService.load();
  const { songs } = await readAllSongs(settings);
  let deleted = 0;
  let failed = 0;
  for (const song of songs) {
    try {
      if (await deleteLibrarySong({ id: song.id, outputRoot: song.root })) deleted += 1;
      else failed += 1;
    } catch {
      failed += 1;
    }
  }
  await hiddenSongs.clear();
  sendJson(response, 200, { deleted, failed });
}

async function handleLibraryShowAll(response) {
  await hiddenSongs.clear();
  sendJson(response, 200, { hidden: 0 });
}

// What the retention setting covers: the songs of the output and archive folders and the finished jobs.
async function retentionTargets(settings) {
  const { songs } = await readAllSongs(settings);
  return { songs, jobs: jobManager.list().filter((job) => ["completed", "failed", "cancelled"].includes(job.status)) };
}

// How much the retention setting would delete right now, for the settings page to show before it is saved.
async function handleRetentionPreview(url, response) {
  const settings = await settingsService.load();
  // The page asks about the number typed in the field, which is not saved yet.
  const asked = url.searchParams.get("days");
  const days = asked === null ? settings.youtube.retentionDays : normalizeRetentionDays(asked);
  const found = findExpired({ ...(await retentionTargets(settings)), days });
  // Songs that never reached YouTube are the ones that cannot be made again, so the page counts them separately.
  const uploads = await uploadRegistry.all();
  const notUploaded = found.songs.filter((song) => !uploads[song.stem]).length;
  sendJson(response, 200, { days, confirmed: settings.youtube.retentionConfirmed === true, songs: found.songs.length, notUploaded, jobs: found.jobs.length, cutoff: found.cutoff ?? "" });
}

let retentionRunning = false;

// Deletes songs (audio, lyric and style files, in the output folder and the archive folder), library hidden marks
// and finished jobs older than the retention setting. Does nothing for -1 or until the settings were saved once.
async function runRetention() {
  if (retentionRunning) return null;
  retentionRunning = true;
  try {
    const settings = await settingsService.load();
    const { retentionDays: days, retentionConfirmed } = settings.youtube;
    if (!retentionConfirmed || days < 0) return null;
    const result = await applyRetention({
      days,
      ...(await retentionTargets(settings)),
      deleteSong: async (song) => Boolean(await deleteLibrarySong({ id: song.id, outputRoot: song.root })),
      removeJob: (id) => jobManager.remove(id) === true,
      forget: (stems) => hiddenSongs.remove(stems),
    });
    if (result.songs || result.jobs || result.failed) {
      console.log(`[retention] kept since ${result.cutoff}: deleted ${result.songs} songs, ${result.jobs} jobs, ${result.failed} failed`);
    }
    return result;
  } catch (error) {
    console.warn(`[retention] ${error instanceof Error ? error.message : error}`);
    return null;
  } finally {
    retentionRunning = false;
  }
}

// Clears the finished jobs from the queue page. Only the list: the songs stay in the library.
async function handleClearFinishedJobs(response) {
  let removed = 0;
  for (const job of jobManager.list()) {
    if (["completed", "failed", "cancelled"].includes(job.status) && jobManager.remove(job.id) === true) removed += 1;
  }
  sendJson(response, 200, { removed });
}

// Starts every failed job again. The failed record is dropped once its replacement is queued, so pressing the button
// twice does not start the same song twice.
async function handleRetryFailedJobs(response) {
  let retried = 0;
  for (const job of jobManager.list()) {
    if (job.status !== "failed") continue;
    if (jobManager.retry(job.id)) {
      jobManager.remove(job.id);
      retried += 1;
    }
  }
  sendJson(response, 202, { retried });
}

// Uploads one library song to the channel of its track and then moves it like an automatic upload does.
async function handleLibraryUpload(id, response) {
  const settings = await settingsService.load();
  const { songs } = await readAllSongs(settings);
  const song = songs.find((item) => item.id === id);
  if (!song) throw new SongYueError("해당 음악을 찾을 수 없습니다.", { code: "SONG_NOT_FOUND", status: 404 });
  if (libraryUploadsInFlight.has(id)) {
    throw new SongYueError("이 곡은 이미 업로드 중입니다.", { code: "UPLOAD_IN_PROGRESS", status: 409 });
  }
  libraryUploadsInFlight.add(id);
  try {
    sendJson(response, 200, await uploadLibrarySong({ song, settings, uploader: youTubeUploader, registry: uploadRegistry }));
  } finally {
    libraryUploadsInFlight.delete(id);
  }
}

/**
 * Streams one song by its YYMMDD-serial id. The id is resolved through the stem pattern rather
 * than joined onto the folder, so a crafted id cannot escape the output directory.
 */
async function handleLibraryAudio(id, response) {
  const settings = await settingsService.load();
  const { songs } = await readAllSongs(settings);
  const song = songs.find((item) => item.id === id);
  if (!song) {
    sendJson(response, 404, { error: "해당 음악을 찾을 수 없습니다.", code: "SONG_NOT_FOUND" });
    return;
  }
  const info = await stat(song.path).catch(() => null);
  if (!info) {
    sendJson(response, 404, { error: "음악 파일이 없습니다.", code: "SONG_FILE_MISSING" });
    return;
  }
  // The player seeks with Range requests, so a single 200 for the whole file would make the audio
  // element treat the response as unseekable.
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(response.req.headers.range ?? ""));
  if (range) {
    const start = range[1] ? Number(range[1]) : Math.max(0, info.size - Number(range[2] || 0));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), info.size - 1) : info.size - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= info.size) {
      response.writeHead(416, { "content-range": `bytes */${info.size}` });
      response.end();
      return;
    }
    response.writeHead(206, {
      "content-type": MIME_TYPES[path.extname(song.path).toLowerCase()] ?? "application/octet-stream",
      "content-length": end - start + 1,
      "content-range": `bytes ${start}-${end}/${info.size}`,
      "accept-ranges": "bytes",
      "cache-control": "no-store",
    });
    createReadStream(song.path, { start, end }).pipe(response);
    return;
  }
  response.writeHead(200, {
    "content-type": MIME_TYPES[path.extname(song.path).toLowerCase()] ?? "application/octet-stream",
    "content-length": info.size,
    "accept-ranges": "bytes",
    "cache-control": "no-store",
  });
  createReadStream(song.path).pipe(response);
}

/** Deletes a song together with its lyric and style sidecars. */
const THUMB_DIR = path.join(ROOT, "data", "runtime", "covers");
const thumbJobs = new Map();

// One frame of the video, shrunk to card size and kept on disk. It is rebuilt when the video file is
// newer, so a swapped album picture shows up without any bookkeeping.
function makeThumbnail(videoPath, target) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, ["-v", "error", "-y", "-ss", "1", "-i", videoPath, "-frames:v", "1", "-vf", "scale=480:-2", "-q:v", "4", target], { windowsHide: true });
    child.once("error", reject);
    child.once("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg 썸네일 실패 (${code})`))));
  });
}

async function handleLibraryThumb(id, response) {
  if (!canComposeVideo) throw new SongYueError("ffmpeg를 찾을 수 없습니다.", { code: "FFMPEG_MISSING", status: 404 });
  const settings = await settingsService.load();
  const { songs } = await readAllSongs(settings);
  const song = songs.find((item) => item.id === id);
  if (!song || song.format !== "mp4") throw new SongYueError("표지를 찾을 수 없습니다.", { code: "THUMB_NOT_FOUND", status: 404 });

  await mkdir(THUMB_DIR, { recursive: true });
  const target = path.join(THUMB_DIR, `${song.stem}.jpg`);
  const [source, cached] = await Promise.all([stat(song.path), stat(target).catch(() => null)]);
  if (!cached || cached.mtimeMs < source.mtimeMs) {
    if (!thumbJobs.has(song.stem)) thumbJobs.set(song.stem, makeThumbnail(song.path, target).finally(() => thumbJobs.delete(song.stem)));
    await thumbJobs.get(song.stem);
  }
  const body = await readFile(target);
  response.writeHead(200, { "content-type": "image/jpeg", "content-length": body.length, "cache-control": "no-cache" });
  response.end(body);
}

let coverBusy = false;

// Swaps the album picture of an existing mp4 song: the audio is copied out untouched, a new picture
// is made for it, and the video is rebuilt over the old file. One at a time - ComfyUI owns the GPU.
async function handleLibraryCover(id, response) {
  if (!canComposeVideo) throw new SongYueError("ffmpeg를 찾을 수 없어 앨범 사진을 바꿀 수 없습니다.", { code: "FFMPEG_MISSING", status: 409 });
  if (coverBusy) throw new SongYueError("다른 곡의 앨범 사진을 만드는 중입니다. 잠시 뒤에 다시 시도해 주세요.", { code: "COVER_BUSY", status: 409 });
  const settings = await settingsService.load();
  const { songs } = await readAllSongs(settings);
  const song = songs.find((item) => item.id === id);
  if (!song) throw new SongYueError("해당 음악을 찾을 수 없습니다.", { code: "SONG_NOT_FOUND", status: 404 });
  if (song.format !== "mp4") throw new SongYueError("앨범 사진은 mp4 영상 곡에만 바꿀 수 있습니다.", { code: "SONG_NOT_VIDEO", status: 400 });

  coverBusy = true;
  const dir = await mkdtemp(path.join(os.tmpdir(), "music-automation-recover-"));
  const rebuilt = song.path.replace(/\.mp4$/i, ".cover-new.mp4");
  try {
    const audioPath = await extractAudio({ videoPath: song.path, audioPath: path.join(dir, "audio.m4a"), ffmpeg: ffmpegPath });
    const lyricBody = String(song.lyrics ?? "").replace(/\[[^\]]*\]/g, "").trim();
    const built = await buildSongVideo({
      audioPath,
      outputPath: rebuilt,
      title: song.title,
      lyrics: lyricBody ? song.lyrics : "",
      style: song.style,
      instrumental: !lyricBody,
      // A fresh picture every time it is asked for, not the same one again, and a new look from the album list.
      seed: Date.now() % 2147483647,
      artStyle: await instructionService.pickAlbum().catch(() => undefined),
      llm: optionalLlmClient(settings),
      env: settings.coverModel && settings.coverModel !== "auto" ? { ...process.env, COVER_COMFY_MODEL: settings.coverModel } : process.env,
      ffmpeg: ffmpegPath,
    });
    try {
      await rm(song.path);
    } catch (error) {
      throw new SongYueError("재생 중인 파일이라 교체하지 못했습니다. 플레이어를 닫고 다시 시도해 주세요.", { code: "SONG_FILE_BUSY", status: 409, cause: error });
    }
    await rename(rebuilt, song.path);
    sendJson(response, 200, { id, source: built.source });
  } finally {
    coverBusy = false;
    await rm(rebuilt, { force: true }).catch(() => {});
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function handleLibraryDelete(id, response) {
  const settings = await settingsService.load();
  const { songs } = await readAllSongs(settings);
  const song = songs.find((item) => item.id === id);
  const result = song ? await deleteLibrarySong({ id, outputRoot: song.root }) : null;
  if (!result) {
    sendJson(response, 404, { error: "해당 음악을 찾을 수 없습니다.", code: "SONG_NOT_FOUND" });
    return;
  }
  sendJson(response, 200, { ...result, outputRoot: song.root });
}

// Title, lyric and style of a song can be edited; the audio never changes.
async function handleLibraryUpdate(id, request, response) {
  const body = await readJsonBody(request);
  const settings = await settingsService.load();
  const { songs } = await readAllSongs(settings);
  const song = songs.find((item) => item.id === id);
  if (!song) throw new SongYueError("해당 음악을 찾을 수 없습니다.", { code: "SONG_NOT_FOUND", status: 404 });
  const patch = {};
  for (const key of ["title", "lyrics", "style"]) if (body[key] !== undefined) patch[key] = body[key];
  sendJson(response, 200, await updateLibrarySong({ outputRoot: song.root, id, ...patch }));
}

// Makes the song again from its (possibly edited) lyric and style, as a new song next to the old one.
async function handleLibraryRegenerate(id, response) {
  const settings = await settingsService.load();
  await syncSongYueUrl(settings);
  const { outputRoot, songs } = await readAllSongs(settings);
  const song = songs.find((item) => item.id === id);
  if (!song) throw new SongYueError("해당 음악을 찾을 수 없습니다.", { code: "SONG_NOT_FOUND", status: 404 });
  if (!String(song.style ?? "").trim()) throw new SongYueError("스타일이 비어 있어 다시 만들 수 없습니다.", { code: "STYLE_REQUIRED", status: 400 });
  const job = jobManager.enqueue(buildRegenerationRequest(song, { outputRoot, instrumentalLora: resolveInstrumentalLora({ name: settings.instrumentalLoras[0] }) }));
  sendJson(response, 202, { job: toClientJob(job) });
}

// The LoRAs SongYUE2 has installed, so the settings page can offer real names instead of trusting a typed one.
async function handleAdapters(response) {
  const settings = await settingsService.load();
  await syncSongYueUrl(settings);
  try {
    const reply = await fetch(`${settings.songYueApiUrl}/api/adapters`, { signal: AbortSignal.timeout(8000) });
    if (!reply.ok) throw new Error(String(reply.status));
    const { adapters = [] } = await reply.json();
    sendJson(response, 200, { adapters: adapters.map((item) => ({ name: String(item.name), displayName: String(item.displayName ?? item.name), stage: item.stage ?? "" })) });
  } catch {
    // Unreachable is not an error for the page: it just cannot tell which names are installed.
    sendJson(response, 200, { adapters: [], unavailable: true });
  }
}

function instructionKind(kind) {
  if (!INSTRUCTION_KINDS.includes(kind)) throw new SongYueError("알 수 없는 목록입니다.", { code: "INSTRUCTION_KIND_INVALID", status: 404 });
  return kind;
}

async function handleInstructionItems(kind, response) {
  sendJson(response, 200, { kind: instructionKind(kind), items: await instructionService.items(kind) });
}

// Writes one list with the LLM from the request text and count, saves it in the file the user named, and remembers the
// file name, the text and the count in the settings so the page shows them again. The page also sends the instruction
// part of its form as it stands, so what was typed in the other lists but not saved yet is not lost when the settings
// are read back.
async function handleInstructionGenerate(kind, request, response) {
  instructionKind(kind);
  const body = await readJsonBody(request);
  const settings = await settingsService.load();
  const file = safeInstructionFileName(body.file, INSTRUCTION_META[kind].file);
  const text = String(body.text ?? "").slice(0, 2000);
  const count = Math.min(100, Math.max(1, Math.floor(Number(body.count)) || INSTRUCTION_META[kind].count));
  const client = llmClientFor(settings);
  // The album look list is made from the pictures in instruction/album-cover when there are any; with no picture in
  // the folder it is written the ordinary way, from the request text or by the model's own choice.
  const fromPictures = kind === "album"
    ? await generateAlbumFromReferences({ dir: path.join(instructionService.dir, "album-cover"), count, text, client, cachePath: path.join(ROOT, "data", "runtime", "album-reference-cache.json") })
    : null;
  const result = fromPictures ?? await generateInstructionItems({ kind, text, count }, client);
  const saved = await instructionService.write(kind, result.items, file);
  settings.instruction = normalizeInstructionSettings(body.instruction ?? settings.instruction);
  settings.instruction.items[kind] = { file: saved, text, count };
  await settingsService.save(settings);
  sendJson(response, 200, { kind, file: saved, count: result.items.length, requested: result.requested, shortBy: result.shortBy, items: result.items, ...(fromPictures ? { pictures: fromPictures.pictures, analyzed: fromPictures.analyzed, fromPrompts: fromPictures.fromPrompts } : {}) });
}

async function handleHealth(response) {
  const settings = await settingsService.load();
  await syncSongYueUrl(settings);
  let songyue = false;
  try {
    await songYueClient.health({ signal: AbortSignal.timeout(4000) });
    songyue = true;
  } catch {
    songyue = false;
  }
  let llm = false;
  let llmProvider = "";
  try {
    const client = llmClientFor(settings);
    llm = Boolean(client.providers.length);
    llmProvider = llmLastUsed?.provider ?? client.provider;
  } catch {
    llm = false;
  }
  sendJson(response, 200, { songyue, llm, llmProvider });
}

// The load of this PC for the top bar. SongYUE2 already reads the GPU (nvidia-smi), CPU and RAM, so it is asked
// instead of reading them a second time. Two more questions say what is using the GPU: SongYUE2 says whether it
// is making a song, ComfyUI whether it is making a picture. Either can be unreachable without hiding the rest.
async function handleSystemStats(response) {
  const settings = await settingsService.load();
  const songyueBase = new URL(settings.songYueApiUrl).origin;
  const comfyBase = (process.env.COMFYUI_URL || "http://127.0.0.1:8190").replace(/\/$/, "");
  const get = async (url) => {
    const reply = await fetch(url, { signal: AbortSignal.timeout(3000) });
    if (!reply.ok) throw new Error(String(reply.status));
    return reply.json();
  };
  const [stats, status, queue] = await Promise.allSettled([
    get(`${songyueBase}/api/system/stats`),
    get(`${songyueBase}/api/generate/status`),
    get(`${comfyBase}/queue`),
  ]);
  if (stats.status !== "fulfilled") {
    sendJson(response, 200, { unavailable: true });
    return;
  }
  sendJson(response, 200, {
    ...stats.value,
    activity: {
      music: status.status === "fulfilled" && status.value?.active === true,
      image: queue.status === "fulfilled" && Array.isArray(queue.value?.queue_running) && queue.value.queue_running.length > 0,
      detail: status.status === "fulfilled" ? String(status.value?.detail ?? "") : "",
    },
  });
}

async function handleLyrics(request, response) {
  const body = await readJsonBody(request);
  const settings = await settingsService.load();
  const result = await generateLyricsAndStyles({ direction: body.direction, mode: body.mode }, llmClientFor(settings));
  sendJson(response, 200, {
    title: result.title,
    lyrics: result.lyrics,
    styles: result.styles.map(toClientStyle),
  });
}

async function handleStyles(request, response) {
  const body = await readJsonBody(request);
  const settings = await settingsService.load();
  const mode = body.mode ?? "melody";
  // When the user already has lyrics, only the style options are regenerated - the lyrics must not
  // be replaced, otherwise pressing the style button would silently discard their text.
  const result = body.lyrics
    ? await generateStylesForLyrics(
        { direction: body.direction, title: body.title, lyrics: body.lyrics, mode },
        llmClientFor(settings),
      )
    : await generateLyricsAndStyles(
        { direction: body.direction, mode },
        llmClientFor(settings),
      );
  sendJson(response, 200, { title: result.title, styles: result.styles.map(toClientStyle) });
}

/** Step 1: topic, lyrics and styles. Nothing is rendered, so the page can show the result first. */
async function handlePrepareSong(request, response) {
  const body = await readJsonBody(request);
  const settings = await settingsService.load();
  const result = await prepareSong(body, {
    client: llmClientFor(settings),
    instruction: instructionService,
    onStep: (step) => console.log(`[song] ${step.step}: ${step.detail}`),
  });
  sendJson(response, 200, {
    direction: result.direction,
    directionPicked: result.directionPicked,
    // What the instruction lists gave this song (null when the old pool was used); sent back with the queue request.
    picks: result.picks,
    short: result.short,
    title: result.title,
    lyrics: result.lyrics,
    mode: result.mode,
    styles: result.styles.map(toClientStyle),
    baseStyle: result.baseStyle,
    languages: result.languages,
    translations: result.translations,
    skipped: result.skipped,
  });
}

/** Step 2: render the Korean song and every checked language, then upload each one. */
async function handleQueueSong(request, response) {
  const body = await readJsonBody(request);
  const settings = await settingsService.load();
  await syncSongYueUrl(settings);
  const result = await queueSong(
    { ...body, outputRoot: body.outputRoot || settings.outputRoot || process.env.MUSIC_OUTPUT_ROOT || undefined },
    {
      client: llmClientFor(settings),
      instruction: instructionService,
      jobManager,
      onStep: (step) => console.log(`[song] ${step.step}: ${step.detail}`),
    }
  );
  sendJson(response, 202, { songs: result.songs, skipped: result.skipped });
}

/**
 * The output-folder picker in the UI: a browser page can never see a real OS path on its own, and
 * this app has no Electron shell to open a native dialog, so the server does the one thing it can
 * do instead - list a directory it can already read and hand back absolute paths.
 */
async function handleBrowse(url, response) {
  sendJson(response, 200, await listDirectory(url.searchParams.get("path") ?? undefined));
}

async function handleCancelJob(id, response) {
  const job = jobManager.cancel(id);
  if (!job) throw new SongYueError("작업을 찾을 수 없습니다.", { code: "JOB_NOT_FOUND", status: 404 });
  sendJson(response, 200, { job: toClientJob(job) });
}

async function handleUploadJob(id, response) {
  if (!jobManager.get(id)) throw new SongYueError("작업을 찾을 수 없습니다.", { code: "JOB_NOT_FOUND", status: 404 });
  const job = jobManager.uploadPending(id);
  if (!job) {
    throw new SongYueError("지금은 업로드할 수 없는 작업입니다. 진행 중이거나 올릴 곡이 없습니다.", {
      code: "JOB_NOT_UPLOADABLE",
      status: 409,
    });
  }
  sendJson(response, 202, { job: toClientJob(job) });
}

async function handleDeleteJob(id, response) {
  const removed = jobManager.remove(id);
  if (removed === null) throw new SongYueError("작업을 찾을 수 없습니다.", { code: "JOB_NOT_FOUND", status: 404 });
  if (!removed) throw new SongYueError("진행 중인 작업은 지울 수 없습니다. 먼저 취소해 주세요.", { code: "JOB_ACTIVE", status: 409 });
  sendJson(response, 200, { id });
}

// The folder comes from the job itself, never from the request, so this cannot be pointed at an
// arbitrary path.
async function handleOpenJobFolder(id, response) {
  const job = jobManager.get(id);
  if (!job) throw new SongYueError("작업을 찾을 수 없습니다.", { code: "JOB_NOT_FOUND", status: 404 });
  const recorded = job.results.find((result) => result.folder)?.folder;
  // Explorer treats a forward-slash path as something else entirely, so hand it the native form.
  const folder = recorded ? path.resolve(recorded) : undefined;
  const exists = folder ? await stat(folder).then((info) => info.isDirectory()).catch(() => false) : false;
  if (!exists) throw new SongYueError("저장된 곡 폴더가 아직 없습니다.", { code: "JOB_FOLDER_MISSING", status: 409 });

  const [command, args] =
    process.platform === "win32" ? ["explorer.exe", [folder]] : process.platform === "darwin" ? ["open", [folder]] : ["xdg-open", [folder]];
  const child = spawn(command, args, { detached: true, stdio: "ignore" });
  child.on("error", () => {});
  child.unref();
  sendJson(response, 200, { folder });
}

async function handleRetryJob(id, response) {
  const job = jobManager.retry(id);
  if (!job) {
    throw new SongYueError("다시 시도할 수 없는 작업입니다.", { code: "JOB_NOT_RETRYABLE", status: 409 });
  }
  sendJson(response, 202, { job: toClientJob(job) });
}

async function handleGetSettings(response) {
  sendJson(response, 200, toClientSettings(await settingsService.load()));
}

async function handleSaveSettings(request, response) {
  const body = await readJsonBody(request);
  if (body.afterUpload === "move" && !path.isAbsolute(String(body.moveFolder ?? "").trim())) {
    throw new SongYueError("업로드 후 이동할 폴더를 절대 경로로 입력해 주세요.", { code: "INVALID_REQUEST", status: 400 });
  }
  const saved = await settingsService.save(fromClientSettings(body));
  sendJson(response, 200, toClientSettings(saved));
  // The retention setting takes effect now instead of at the next hourly run.
  void runRetention();
}

function oauthClient() {
  const clientId = process.env.YOUTUBE_CLIENT_ID;
  const clientSecret = process.env.YOUTUBE_CLIENT_SECRET;
  if (!clientId) {
    throw new SongYueError("YouTube OAuth 클라이언트 ID가 설정되지 않았습니다. .env 의 YOUTUBE_CLIENT_ID 를 확인해 주세요.", {
      code: "YOUTUBE_OAUTH_NOT_CONFIGURED",
      status: 400,
    });
  }
  return { clientId, clientSecret };
}

function publicOrigin(request) {
  return process.env.PUBLIC_ORIGIN || `http://${request.headers.host || `127.0.0.1:${PORT}`}`;
}

// Account ids must never collide: deriving them from the account count would reuse an id after a
// deletion and silently overwrite the wrong channel's stored OAuth credentials.
function nextYoutubeAccountId(settings) {
  const taken = new Set(settings.youtube.accounts.map((account) => account.id));
  let index = taken.size + 1;
  while (taken.has(`youtube-${index}`)) index += 1;
  return `youtube-${index}`;
}

// The playlists of one linked channel, for the settings page to choose from.
async function handleYoutubePlaylists(url, response) {
  const settings = await settingsService.load();
  const account = settings.youtube.accounts.find((item) => item.id === url.searchParams.get("accountId"));
  if (!account) throw new SongYueError("연결된 채널을 찾지 못했습니다.", { code: "INVALID_REQUEST", status: 404 });
  sendJson(response, 200, { playlists: await youTubeUploader.listPlaylists({ account }) });
}

// accountId=all sums every linked channel; one failing channel is reported in its own entry instead of failing the page.
async function handleYoutubeStats(url, response) {
  const settings = await settingsService.load();
  const wanted = url.searchParams.get("accountId") || "all";
  const days = [7, 28, 90].includes(Number(url.searchParams.get("days"))) ? Number(url.searchParams.get("days")) : 28;
  const accounts = settings.youtube.accounts.filter((item) => item.refreshToken && (wanted === "all" || item.id === wanted));
  if (wanted !== "all" && !accounts.length) throw new SongYueError("연결된 채널을 찾지 못했습니다.", { code: "INVALID_REQUEST", status: 404 });
  const channels = await Promise.all(accounts.map(async (account) => {
    try {
      return { ...(await fetchChannelStats({ account, uploader: youTubeUploader, days })), name: account.label || account.channelName || account.id, error: "" };
    } catch (error) {
      return { accountId: account.id, name: account.label || account.channelName || account.id, error: toPublicError(error).error };
    }
  }));
  sendJson(response, 200, { channels });
}

async function handleAuthorize(request, response) {
  const body = await readJsonBody(request);
  if (!ACCOUNT_ROLES.includes(body.role)) {
    throw new SongYueError("연결할 채널의 언어를 지정해 주세요.", { code: "INVALID_REQUEST", status: 400 });
  }
  const { clientId } = oauthClient();
  const origin = publicOrigin(request);
  const state = randomUUID();
  const redirectUri = `${origin}/api/youtube/oauth/callback`;
  // The exact redirect_uri handed to Google is remembered per authorization. Google rejects the
  // token exchange if the callback re-derives a different origin than the one it was given.
  pendingAuthorizations.set(state, { createdAt: Date.now(), redirectUri, role: body.role });
  sendJson(response, 200, {
    authorizationUrl: createAuthorizationUrl({ clientId, redirectUri, state }),
  });
}

async function handleOauthCallback(url, response) {
  if (url.searchParams.get("error")) {
    sendText(response, 400, "YouTube 계정 연결이 취소되었습니다. 창을 닫고 다시 시도해 주세요.");
    return;
  }
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const pending = state ? pendingAuthorizations.get(state) : undefined;
  if (!code || !pending) {
    sendText(response, 400, "YouTube 인가 요청이 만료되었습니다. 설정 화면에서 다시 시도해 주세요.");
    return;
  }
  pendingAuthorizations.delete(state);
  const { redirectUri, role } = pending;

  try {
    const { clientId, clientSecret } = oauthClient();
    const settings = await settingsService.load();
    const id = nextYoutubeAccountId(settings);
    const linked = await linkYoutubeChannel({
      code,
      clientId,
      clientSecret,
      redirectUri,
      existingRefreshToken: null,
    });
    await settingsService.upsertYoutubeAccount(
      { id, label: linked.title, channelId: linked.channelId, role },
      { clientId, clientSecret, refreshToken: linked.refreshToken },
    );
    sendText(response, 200, `YouTube 채널 "${linked.title}" 연결이 완료되었습니다. 이 창을 닫고 설정 화면을 새로고침해 주세요.`);
  } catch (error) {
    sendText(response, 500, `YouTube 계정 연결에 실패했습니다: ${toPublicError(error).error}`);
  }
}

async function handleDeleteAccount(url, response) {
  const id = decodeURIComponent(url.pathname.split("/").pop());
  const settings = await settingsService.load();
  const next = {
    ...settings,
    youtube: {
      ...settings.youtube,
      accounts: settings.youtube.accounts.filter((account) => account.id !== id),
    },
  };
  if (next.youtube.accounts.length !== settings.youtube.accounts.length) {
    await settingsService.save(next);
  }
  sendJson(response, 200, toClientSettings(await settingsService.load()));
}

async function serveStatic(url, response) {
  const relative = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "");
  const candidate = path.join(WEB_DIST, relative);
  if (!candidate.startsWith(WEB_DIST)) return sendText(response, 403, "접근이 거부되었습니다.");

  const target = (await stat(candidate).then((s) => (s.isFile() ? candidate : null)).catch(() => null)) ?? path.join(WEB_DIST, "index.html");
  try {
    const body = await readFile(target);
    response.writeHead(200, { "content-type": MIME_TYPES[path.extname(target)] ?? "application/octet-stream" });
    response.end(body);
  } catch {
    sendText(response, 404, "빌드된 화면을 찾을 수 없습니다. 먼저 npm run build 를 실행해 주세요.");
  }
}

// toPublicError deliberately keeps the HTTP status out of the JSON body, so the status has to be
// read off the thrown error itself - anything that is not a SongYueError is a genuine bug and
// stays a 500.
function statusFor(error) {
  return error?.status ?? 500;
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url, "http://127.0.0.1");
  const { pathname } = url;
  const method = request.method ?? "GET";

  try {
    if (pathname === "/api/health") return await handleHealth(response);
    if (pathname === "/api/songyue/adapters" && method === "GET") return await handleAdapters(response);
    if (pathname === "/api/system/stats" && method === "GET") return await handleSystemStats(response);
    if (pathname === "/api/instruction" && method === "GET") return sendJson(response, 200, await instructionService.status());
    const instructionItems = /^\/api\/instruction\/([a-z]+)\/items$/.exec(pathname);
    if (instructionItems && method === "GET") return await handleInstructionItems(instructionItems[1], response);
    const instructionGenerate = /^\/api\/instruction\/([a-z]+)\/generate$/.exec(pathname);
    if (instructionGenerate && method === "POST") return await handleInstructionGenerate(instructionGenerate[1], request, response);
    if (pathname === "/api/library" && method === "GET") return await handleLibrary(response);
    if (pathname === "/api/library/hide-all" && method === "POST") return await handleLibraryHideAll(response);
    if (pathname === "/api/library/show-all" && method === "POST") return await handleLibraryShowAll(response);
    if (pathname === "/api/library/purge-all" && method === "POST") return await handleLibraryPurgeAll(response);
    const libraryAudio = /^\/api\/library\/audio\/(.+)$/.exec(pathname);
    if (libraryAudio && method === "GET") return await handleLibraryAudio(decodeURIComponent(libraryAudio[1]), response);
    const libraryThumb = /^\/api\/library\/thumb\/(.+)$/.exec(pathname);
    if (libraryThumb && method === "GET") return await handleLibraryThumb(decodeURIComponent(libraryThumb[1]), response);
    const libraryCover = /^\/api\/library\/([^/]+)\/cover$/.exec(pathname);
    if (libraryCover && method === "POST") return await handleLibraryCover(decodeURIComponent(libraryCover[1]), response);
    const libraryUpload = /^\/api\/library\/([^/]+)\/upload$/.exec(pathname);
    if (libraryUpload && method === "POST") return await handleLibraryUpload(decodeURIComponent(libraryUpload[1]), response);
    const libraryRegenerate = /^\/api\/library\/([^/]+)\/regenerate$/.exec(pathname);
    if (libraryRegenerate && method === "POST") return await handleLibraryRegenerate(decodeURIComponent(libraryRegenerate[1]), response);
    const librarySong = /^\/api\/library\/([^/]+)$/.exec(pathname);
    if (librarySong && method === "PATCH") return await handleLibraryUpdate(decodeURIComponent(librarySong[1]), request, response);
    if (librarySong && method === "DELETE") return await handleLibraryDelete(decodeURIComponent(librarySong[1]), response);
    if (pathname === "/api/llm/status" && method === "GET") return await handleLlmStatus(response);
    if (pathname === "/api/lyrics/generate" && method === "POST") return await handleLyrics(request, response);
    if (pathname === "/api/styles/generate" && method === "POST") return await handleStyles(request, response);
    if (pathname === "/api/jobs" && method === "GET") {
      return sendJson(response, 200, { jobs: jobManager.list().map(toClientJob) });
    }
    if (pathname === "/api/jobs/clear-finished" && method === "POST") return await handleClearFinishedJobs(response);
    if (pathname === "/api/jobs/retry-failed" && method === "POST") return await handleRetryFailedJobs(response);
    if (pathname === "/api/retention" && method === "GET") return await handleRetentionPreview(url, response);
    if (pathname === "/api/cover-models" && method === "GET") return sendJson(response, 200, await listComfyModels({ endpoint: process.env.COMFYUI_URL || "http://127.0.0.1:8190" }));
    const jobCancel = /^\/api\/jobs\/([^/]+)\/cancel$/.exec(pathname);
    if (jobCancel && method === "POST") return await handleCancelJob(decodeURIComponent(jobCancel[1]), response);
    const jobUpload = /^\/api\/jobs\/([^/]+)\/upload$/.exec(pathname);
    if (jobUpload && method === "POST") return await handleUploadJob(decodeURIComponent(jobUpload[1]), response);
    const jobFolder = /^\/api\/jobs\/([^/]+)\/open-folder$/.exec(pathname);
    if (jobFolder && method === "POST") return await handleOpenJobFolder(decodeURIComponent(jobFolder[1]), response);
    const jobItem = /^\/api\/jobs\/([^/]+)$/.exec(pathname);
    if (jobItem && method === "DELETE") return await handleDeleteJob(decodeURIComponent(jobItem[1]), response);
    const jobRetry = /^\/api\/jobs\/([^/]+)\/retry$/.exec(pathname);
    if (jobRetry && method === "POST") return await handleRetryJob(decodeURIComponent(jobRetry[1]), response);
    if (pathname === "/api/browse" && method === "GET") return await handleBrowse(url, response);
    if (pathname === "/api/songs/prepare" && method === "POST") return await handlePrepareSong(request, response);
    if (pathname === "/api/songs/queue" && method === "POST") return await handleQueueSong(request, response);
    if (pathname === "/api/settings" && method === "GET") return await handleGetSettings(response);
    if (pathname === "/api/settings" && method === "PUT") return await handleSaveSettings(request, response);
    if (pathname === "/api/youtube/authorize" && method === "POST") return await handleAuthorize(request, response);
    if (pathname === "/api/youtube/playlists" && method === "GET") return await handleYoutubePlaylists(url, response);
    if (pathname === "/api/youtube/stats" && method === "GET") return await handleYoutubeStats(url, response);
    if (pathname === "/api/youtube/oauth/callback") return await handleOauthCallback(url, response);
    if (/^\/api\/youtube\/accounts\/[^/]+$/.test(pathname) && method === "DELETE") {
      return await handleDeleteAccount(url, response);
    }
    if (pathname.startsWith("/api/")) {
      return sendJson(response, 404, { error: "API 경로를 찾을 수 없습니다.", code: "ROUTE_NOT_FOUND" });
    }
    if (method === "GET" || method === "HEAD") return await serveStatic(url, response);
    return sendText(response, 405, "지원하지 않는 요청입니다.");
  } catch (error) {
    if (error?.code === "YOUTUBE_REFRESH_TOKEN_MISSING") console.warn(error.message);
    sendJson(response, statusFor(error), toPublicError(error));
  }
});

server.listen(PORT, "127.0.0.1", () => {
  // Old songs and jobs are cleaned up once now and then every hour.
  void runRetention();
  setInterval(() => void runRetention(), 60 * 60 * 1000).unref();
  createScheduler({
    settingsService,
    makeClient: llmClientFor,
    instruction: instructionService,
    jobManager,
    syncSongYueUrl,
    stateFile: path.join(ROOT, "data", "runtime", "schedule.json"),
  }).start();
  console.log(`[music-automation] API server on http://127.0.0.1:${PORT}`);
  console.log(`[music-automation] .env: ${env.loaded ? env.file : "not found (using settings and environment)"}`);
  console.log(`[music-automation] output root: ${process.env.MUSIC_OUTPUT_ROOT || defaultOutputRoot()}`);
  // The list files are read when they are first needed; a new install gets them written from the seed lists.
  instructionService.ensureSeeded().then(
    (created) => console.log(`[music-automation] instruction folder: ${instructionService.dir}${created.length ? ` (created: ${created.join(", ")})` : ""}`),
    (error) => console.warn(`[music-automation] instruction folder could not be prepared: ${error.message}`),
  );
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
