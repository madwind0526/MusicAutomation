import { SongYueError } from "../songyue/errors.mjs";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const CHANNEL_URL = "https://www.googleapis.com/youtube/v3/channels";
// Four scopes - read-only analytics, no comment access.
//   youtube.upload   - the resumable upload itself
//   youtube.readonly - channels.list?mine=true rejects an upload-only token with
//                      "insufficient authentication scopes"
//   youtube.force-ssl - adding an uploaded video to a playlist (playlistItems.insert) and listing the playlists
// There is deliberately no broader scope: channels.list?mine=true returns the primary channel of
// the signed-in identity and nothing else (it cannot enumerate brand accounts), so reading a brand
// channel relies on the operator picking that channel on Google's account chooser before approving.
const UPLOAD_SCOPE = "https://www.googleapis.com/auth/youtube.upload";
const CHANNEL_SCOPE = "https://www.googleapis.com/auth/youtube.readonly";
const PLAYLIST_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl";
//   yt-analytics.readonly - the per-day views / watch time / subscriber series of the stats page
const ANALYTICS_SCOPE = "https://www.googleapis.com/auth/yt-analytics.readonly";
const REQUESTED_SCOPES = [UPLOAD_SCOPE, CHANNEL_SCOPE, PLAYLIST_SCOPE, ANALYTICS_SCOPE].join(" ");

function oauthError(label) {
  return (response, body) => {
    throw new SongYueError(`${label}에 실패했습니다 (${response.status}): ${(body || "").slice(0, 200)}`, {
      code: "YOUTUBE_OAUTH_FAILED",
      status: 502,
    });
  };
}

export function createAuthorizationUrl({ clientId, redirectUri, state }) {
  if (!clientId) {
    throw new SongYueError("YouTube OAuth 클라이언트 ID가 설정되지 않았습니다. .env 의 YOUTUBE_CLIENT_ID 를 확인해 주세요.", {
      code: "YOUTUBE_OAUTH_NOT_CONFIGURED",
      status: 400,
    });
  }
  const url = new URL(AUTH_URL);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", REQUESTED_SCOPES);
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "true");
  if (state) url.searchParams.set("state", state);
  return url.toString();
}

async function exchangeAuthorizationCode({ code, clientId, clientSecret, redirectUri, fetchImpl = globalThis.fetch }) {
  const response = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret ?? "",
      code,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.access_token) oauthError("YouTube 인가 코드 교환")(response, payload?.error_description ?? payload?.error);

  // Google only returns refresh_token on the first consent for a given scope set; on a later
  // re-consent it may be omitted entirely, so an already stored refresh token has to be reused
  // rather than treated as a failed link.
  return {
    accessToken: payload.access_token,
    refreshToken: typeof payload.refresh_token === "string" && payload.refresh_token ? payload.refresh_token : null,
  };
}

export async function fetchChannelProfile(accessToken, fetchImpl = globalThis.fetch) {
  const response = await fetchImpl(`${CHANNEL_URL}?part=snippet&mine=true`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) oauthError("YouTube 채널 정보 조회")(response, payload?.error?.message);

  // An empty list means the signed-in identity has no primary channel. A Google login that only
  // owns brand accounts lands here, because mine=true can never enumerate those - the operator has
  // to switch to the wanted channel on Google's account chooser and approve again.
  const channel = (payload.items ?? []).find((item) => item?.id);
  if (!channel) {
    throw new SongYueError(
      "로그인한 신원에서 기본 YouTube 채널을 찾지 못했습니다. Google 로그인 화면에서 업로드할 채널을 먼저 선택한 뒤 다시 승인해 주세요. 브랜드 계정만 쓰는 경우에도 반드시 채널을 선택해야 합니다.",
      { code: "YOUTUBE_CHANNEL_NOT_FOUND", status: 404 },
    );
  }
  return {
    channelId: channel.id,
    title: channel.snippet?.title ?? "YouTube 채널",
    thumbnail: channel.snippet?.thumbnails?.default?.url ?? "",
  };
}

export async function linkYoutubeChannel({
  code,
  clientId,
  clientSecret,
  redirectUri,
  existingRefreshToken = null,
  fetchImpl = globalThis.fetch,
}) {
  const exchanged = await exchangeAuthorizationCode({ code, clientId, clientSecret, redirectUri, fetchImpl });
  const refreshToken = exchanged.refreshToken ?? existingRefreshToken;
  if (!refreshToken) {
    throw new SongYueError("YouTube 갱신 토큰을 받지 못했습니다. 다시 연결할 때 '계정 접근 허용'을 선택해 주세요.", {
      code: "YOUTUBE_REFRESH_TOKEN_MISSING",
      status: 400,
    });
  }
  const profile = await fetchChannelProfile(exchanged.accessToken, fetchImpl);
  return { ...profile, refreshToken };
}
