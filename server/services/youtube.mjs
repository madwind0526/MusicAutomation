import { readFile } from "node:fs/promises";
import path from "node:path";
import { SongYueError } from "../songyue/errors.mjs";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const UPLOAD_URL = "https://www.googleapis.com/upload/youtube/v3/videos";
const PLAYLISTS_URL = "https://www.googleapis.com/youtube/v3/playlists";
const PLAYLIST_ITEMS_URL = "https://www.googleapis.com/youtube/v3/playlistItems";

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

// YouTube only accepts video. The app renders wav, mp3 and mp4, and only the mp4 is a video - an
// audio-only file fails at YouTube's processing step after the whole upload has been spent.
export function isYouTubeVideoFile(filePath) {
  return path.extname(String(filePath ?? "")).toLowerCase() === ".mp4";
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

  // A token linked before playlists were supported has no permission for them; the user has to link the channel again.
  async playlistError(response, label) {
    const text = await response.text().catch(() => "");
    if (response.status === 403 && /insufficient|scope/i.test(text)) {
      throw new SongYueError(`${label}에 실패했습니다: 재생목록 권한이 없습니다. 설정에서 이 채널을 다시 연결해 주세요.`, {
        code: "YOUTUBE_PLAYLIST_SCOPE_MISSING",
        status: 403,
      });
    }
    throw new SongYueError(`${label}에 실패했습니다 (${response.status}): ${text.slice(0, 300)}`, { code: "YOUTUBE_PLAYLIST_FAILED", status: 502 });
  }

  /** The playlists of the linked channel, newest first, for the settings page to choose from. */
  async listPlaylists({ account }) {
    const accessToken = await this.refreshAccessToken(account);
    const playlists = [];
    let pageToken = "";
    do {
      const query = new URLSearchParams({ part: "snippet,contentDetails", mine: "true", maxResults: "50" });
      if (pageToken) query.set("pageToken", pageToken);
      const response = await this.fetchImpl(`${PLAYLISTS_URL}?${query}`, { headers: { Authorization: `Bearer ${accessToken}` } });
      if (!response.ok) await this.playlistError(response, "재생목록 조회");
      const payload = await response.json();
      for (const item of payload.items ?? []) {
        if (item?.id) playlists.push({ id: item.id, title: item.snippet?.title ?? item.id, count: item.contentDetails?.itemCount ?? 0 });
      }
      pageToken = payload.nextPageToken ?? "";
    } while (pageToken && playlists.length < 200);
    return playlists;
  }

  async addToPlaylist({ account, videoId, playlistId }) {
    const accessToken = await this.refreshAccessToken(account);
    const response = await this.fetchImpl(`${PLAYLIST_ITEMS_URL}?part=snippet`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json; charset=UTF-8" },
      body: JSON.stringify({ snippet: { playlistId, resourceId: { kind: "youtube#video", videoId } } }),
    });
    if (!response.ok) await this.playlistError(response, "재생목록에 추가");
    return response.json();
  }

  /**
   * Puts an uploaded video in the playlist chosen for the channel. The video is already public by now, so a failure
   * here must not fail the upload: it comes back as a message the caller shows and keeps going.
   */
  async addUploadedToPlaylist({ account, videoId }) {
    if (!account?.playlistId || !videoId) return { added: false, error: "" };
    try {
      await this.addToPlaylist({ account, videoId, playlistId: account.playlistId });
      return { added: true, error: "" };
    } catch (error) {
      return { added: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async uploadFile({ account, filePath, title, description = "", tags = [], privacyStatus = "private", categoryId = "10", aiDisclosure = true, notifySubscribers = false }) {
    const accessToken = await this.refreshAccessToken(account);
    const file = await readFile(filePath);
    const extension = path.extname(filePath).toLowerCase();
    const mimeType = extension === ".mp4" ? "video/mp4" : extension === ".mp3" ? "audio/mpeg" : "audio/wav";
    const metadata = {
      snippet: { title, description, tags, categoryId },
      // These songs are never made for kids. Saying so on every upload keeps YouTube from falling back on the
      // channel's default (or from asking in Studio) and from limiting comments and features on the video.
      // containsSyntheticMedia is YouTube's "AI use" disclosure. It is only sent when it is on: turning the setting
      // off must not claim the opposite, only leave the question to Studio.
      status: { privacyStatus, selfDeclaredMadeForKids: false, ...(aiDisclosure ? { containsSyntheticMedia: true } : {}) }
    };
    const initiate = await this.fetchImpl(`${UPLOAD_URL}?uploadType=resumable&part=snippet,status&notifySubscribers=${notifySubscribers ? "true" : "false"}`, {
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
