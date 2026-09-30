import { readFile } from "node:fs/promises";
import path from "node:path";
import { SongYueError } from "../songyue/errors.mjs";
import { selectedYouTubeAccounts } from "./settings.mjs";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const UPLOAD_URL = "https://www.googleapis.com/upload/youtube/v3/videos";

export function createUploadPlan(songs, settings) {
  const accounts = selectedYouTubeAccounts(settings);
  if (!accounts.length) throw new SongYueError("업로드할 YouTube 계정을 하나 이상 선택해 주세요.", { code: "YOUTUBE_ACCOUNT_REQUIRED", status: 400 });
  return songs.map((song, index) => ({ song, account: accounts[index % accounts.length], sequence: index + 1 }));
}

// Every failure in this module is something the user can act on (a revoked token, a quota limit,
// a rejected file), so each one is raised as a SongYueError with its own code. toPublicError only
// passes SongYueError messages through - anything else gets masked as an unknown error, which
// would hide the actual reason an upload failed.
async function responseError(response, label, code) {
  const text = await response.text().catch(() => "");
  throw new SongYueError(`${label}에 실패했습니다 (${response.status}): ${text.slice(0, 300)}`, {
    code,
    status: 502,
    details: { upstreamStatus: response.status },
  });
}

export class YouTubeUploader {
  constructor({ fetchImpl = globalThis.fetch } = {}) {
    this.fetchImpl = fetchImpl;
  }

  async refreshAccessToken(account) {
    if (!account.clientId || !account.clientSecret || !account.refreshToken) {
      throw new SongYueError(`${account.label || account.id} 계정의 OAuth 인증 정보가 없습니다. 설정에서 계정을 다시 연결해 주세요.`, {
        code: "YOUTUBE_CREDENTIALS_MISSING",
        status: 400,
      });
    }
    const body = new URLSearchParams({
      client_id: account.clientId,
      client_secret: account.clientSecret,
      refresh_token: account.refreshToken,
      grant_type: "refresh_token"
    });
    const response = await this.fetchImpl(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body
    });
    if (!response.ok) await responseError(response, "YouTube 로그인 갱신", "YOUTUBE_TOKEN_REFRESH_FAILED");
    const payload = await response.json();
    if (!payload.access_token) {
      throw new SongYueError(`${account.label || account.id} 계정에서 YouTube 로그인 토큰을 받지 못했습니다.`, {
        code: "YOUTUBE_TOKEN_MISSING",
        status: 502,
      });
    }
    return payload.access_token;
  }

  async uploadFile({ account, filePath, title, description = "", tags = [], privacyStatus = "private", categoryId = "10" }) {
    const accessToken = await this.refreshAccessToken(account);
    const file = await readFile(filePath);
    const extension = path.extname(filePath).toLowerCase();
    const mimeType = extension === ".mp4" ? "video/mp4" : extension === ".mp3" ? "audio/mpeg" : "audio/wav";
    const metadata = {
      snippet: { title, description, tags, categoryId },
      status: { privacyStatus }
    };
    const initiate = await this.fetchImpl(`${UPLOAD_URL}?uploadType=resumable&part=snippet,status`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Length": String(file.byteLength),
        "X-Upload-Content-Type": mimeType
      },
      body: JSON.stringify(metadata)
    });
    if (!initiate.ok) await responseError(initiate, "YouTube 업로드 시작", "YOUTUBE_UPLOAD_START_FAILED");
    const location = initiate.headers.get("location");
    if (!location) {
      throw new SongYueError("YouTube 업로드 URL을 받지 못했습니다.", { code: "YOUTUBE_UPLOAD_URL_MISSING", status: 502 });
    }
    const upload = await this.fetchImpl(location, {
      method: "PUT",
      headers: { "Content-Length": String(file.byteLength), "Content-Type": mimeType },
      body: file
    });
    if (!upload.ok) await responseError(upload, "YouTube 파일 업로드", "YOUTUBE_UPLOAD_FAILED");
    return upload.json();
  }
}

export async function uploadSongsSequentially({ songs, settings, uploader = new YouTubeUploader(), metadataForSong }) {
  const plan = createUploadPlan(songs, settings);
  const results = [];
  for (const item of plan) {
    const metadata = metadataForSong
      ? await metadataForSong(item.song, item.sequence)
      : { title: item.song.title || path.parse(item.song.filePath).name };
    const video = await uploader.uploadFile({
      account: item.account,
      filePath: item.song.filePath,
      privacyStatus: settings.youtube?.privacyStatus ?? "private",
      categoryId: settings.youtube?.categoryId ?? "10",
      ...metadata
    });
    results.push({
      sequence: item.sequence,
      song: item.song,
      accountId: item.account.id,
      videoId: video.id,
      url: video.id ? `https://www.youtube.com/watch?v=${video.id}` : null
    });
  }
  return results;
}
