import assert from "node:assert/strict";
import test from "node:test";
import { YouTubeUploader, isYouTubeVideoFile } from "./youtube.mjs";
import { createAuthorizationUrl, fetchChannelProfile } from "./youtube-oauth.mjs";

test("YouTube에는 mp4 영상만 올릴 수 있고 mp3와 wav는 올리지 않는다", () => {
  assert.equal(isYouTubeVideoFile("C:/out/260930-6.mp4"), true);
  assert.equal(isYouTubeVideoFile("C:/out/260930-6.MP4"), true);
  assert.equal(isYouTubeVideoFile("C:/out/260930-9.mp3"), false);
  assert.equal(isYouTubeVideoFile("C:/out/260930-9.wav"), false);
  assert.equal(isYouTubeVideoFile(undefined), false);
});

test("인증 URL 은 업로드와 채널 조회 권한을 함께 요청한다", () => {
  const url = new URL(createAuthorizationUrl({ clientId: "cid", redirectUri: "http://127.0.0.1:4312/cb", state: "s" }));
  const scopes = url.searchParams.get("scope").split(" ");
  // channels.list?mine=true rejects an upload-only token with "insufficient authentication scopes",
  // so youtube.readonly is mandatory alongside youtube.upload. Nothing broader may be requested -
  // youtube.channel is not a real scope and Google rejects the whole consent with invalid_scope.
  assert.ok(scopes.includes("https://www.googleapis.com/auth/youtube.upload"));
  assert.ok(scopes.includes("https://www.googleapis.com/auth/youtube.readonly"));
  // youtube.force-ssl is what lets an uploaded video be added to a playlist.
  assert.ok(scopes.includes("https://www.googleapis.com/auth/youtube.force-ssl"));
  assert.equal(scopes.length, 3);
  assert.equal(url.searchParams.get("access_type"), "offline");
  assert.equal(url.searchParams.get("prompt"), "consent");
});


test("mine=true 가 돌려준 기본 채널의 이름과 ID 를 읽는다", async () => {
  const fetchImpl = async (url) => {
    assert.match(url, /channels\?part=snippet&mine=true$/);
    return {
      ok: true,
      json: async () => ({
        items: [{ id: "UC-brand1", snippet: { title: "브랜드 1", thumbnails: { default: { url: "a.jpg" } } } }],
      }),
    };
  };
  const profile = await fetchChannelProfile("token", fetchImpl);
  assert.equal(profile.channelId, "UC-brand1");
  assert.equal(profile.title, "브랜드 1");
  assert.equal(profile.thumbnail, "a.jpg");
});

test("기본 채널이 없으면 채널 선택을 안내하는 오류를 낸다", async () => {
  // mine=true can never enumerate brand accounts, so an identity that only owns brand channels
  // comes back empty and the operator has to pick the channel on Google's account chooser.
  const fetchImpl = async () => ({ ok: true, json: async () => ({ items: [] }) });
  await assert.rejects(() => fetchChannelProfile("token", fetchImpl), /채널을 먼저 선택/);
});

test("업로드는 항상 아동용이 아님으로 신고한다", async () => {
  const { mkdtemp, writeFile } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const { YouTubeUploader } = await import("./youtube.mjs");

  const dir = await mkdtemp(path.join(os.tmpdir(), "yt-kids-"));
  const file = path.join(dir, "song.mp4");
  await writeFile(file, Buffer.from("video"));

  let sent = null;
  const fetchImpl = async (url, init) => {
    if (String(url).includes("oauth2")) return { ok: true, json: async () => ({ access_token: "token" }) };
    if (init?.method === "POST") {
      sent = JSON.parse(init.body);
      return { ok: true, headers: { get: () => "https://upload.example/session" } };
    }
    return { ok: true, json: async () => ({ id: "video-1" }) };
  };
  const uploader = new YouTubeUploader({ fetchImpl });
  const video = await uploader.uploadFile({
    account: { id: "a", label: "A", clientId: "c", clientSecret: "s", refreshToken: "r" },
    filePath: file,
    title: "곡",
    privacyStatus: "public",
  });

  assert.equal(video.id, "video-1");
  assert.equal(sent.status.selfDeclaredMadeForKids, false);
  assert.equal(sent.status.privacyStatus, "public");
});

test("업로드는 기본으로 AI 사용을 공개하고 구독자 알림은 보내지 않는다", async () => {
  const { mkdtemp, writeFile } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const { YouTubeUploader } = await import("./youtube.mjs");
  const dir = await mkdtemp(path.join(os.tmpdir(), "yt-ai-"));
  const file = path.join(dir, "song.mp4");
  await writeFile(file, Buffer.from("video"));

  async function upload(options) {
    let initiateUrl = "";
    let sent = null;
    const fetchImpl = async (url, init) => {
      if (String(url).includes("oauth2")) return { ok: true, json: async () => ({ access_token: "token" }) };
      if (init?.method === "POST") {
        initiateUrl = String(url);
        sent = JSON.parse(init.body);
        return { ok: true, headers: { get: () => "https://upload.example/session" } };
      }
      return { ok: true, json: async () => ({ id: "video-1" }) };
    };
    await new YouTubeUploader({ fetchImpl }).uploadFile({
      account: { id: "a", label: "A", clientId: "c", clientSecret: "s", refreshToken: "r" },
      filePath: file,
      title: "곡",
      ...options,
    });
    return { initiateUrl, sent };
  }

  const defaults = await upload({});
  assert.equal(defaults.sent.status.containsSyntheticMedia, true);
  assert.match(defaults.initiateUrl, /notifySubscribers=false/);

  const off = await upload({ aiDisclosure: false, notifySubscribers: true });
  assert.equal("containsSyntheticMedia" in off.sent.status, false, "끄면 필드를 보내지 않는다");
  assert.match(off.initiateUrl, /notifySubscribers=true/);
});

// ---------- playlists ----------

const PLAYLIST_ACCOUNT = { id: "a", label: "A", clientId: "c", clientSecret: "s", refreshToken: "r", playlistId: "PL1" };

function playlistFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).includes("oauth2.googleapis.com")) return { ok: true, json: async () => ({ access_token: "token" }) };
    return handler(String(url), init);
  };
  return { calls, fetchImpl };
}

test("올린 영상은 채널에 지정한 재생목록에 추가된다", async () => {
  const { calls, fetchImpl } = playlistFetch(() => ({ ok: true, json: async () => ({ id: "item-1" }) }));
  const result = await new YouTubeUploader({ fetchImpl }).addUploadedToPlaylist({ account: PLAYLIST_ACCOUNT, videoId: "video-1" });

  assert.deepEqual(result, { added: true, error: "" });
  const insert = calls.find((call) => call.url.includes("/playlistItems"));
  assert.equal(insert.init.method, "POST");
  assert.deepEqual(JSON.parse(insert.init.body).snippet, { playlistId: "PL1", resourceId: { kind: "youtube#video", videoId: "video-1" } });
});

test("재생목록을 정하지 않은 채널은 아무것도 요청하지 않는다", async () => {
  const { calls, fetchImpl } = playlistFetch(() => ({ ok: true, json: async () => ({}) }));
  const result = await new YouTubeUploader({ fetchImpl }).addUploadedToPlaylist({ account: { ...PLAYLIST_ACCOUNT, playlistId: "" }, videoId: "video-1" });
  assert.deepEqual(result, { added: false, error: "" });
  assert.equal(calls.length, 0);
});

test("재생목록에 넣지 못해도 업로드는 실패로 만들지 않고 이유를 돌려준다", async () => {
  const { fetchImpl } = playlistFetch(() => ({ ok: false, status: 403, text: async () => "Request had insufficient authentication scopes." }));
  const result = await new YouTubeUploader({ fetchImpl }).addUploadedToPlaylist({ account: PLAYLIST_ACCOUNT, videoId: "video-1" });
  assert.equal(result.added, false);
  assert.match(result.error, /다시 연결/);
});

test("채널의 재생목록을 이름과 영상 수로 읽는다", async () => {
  const { calls, fetchImpl } = playlistFetch(() => ({
    ok: true,
    json: async () => ({ items: [{ id: "PL1", snippet: { title: "가을 노래" }, contentDetails: { itemCount: 12 } }, { id: "PL2", snippet: { title: "Mix" }, contentDetails: { itemCount: 0 } }] }),
  }));
  const playlists = await new YouTubeUploader({ fetchImpl }).listPlaylists({ account: PLAYLIST_ACCOUNT });
  assert.deepEqual(playlists, [{ id: "PL1", title: "가을 노래", count: 12 }, { id: "PL2", title: "Mix", count: 0 }]);
  assert.match(calls.find((call) => call.url.includes("/playlists")).url, /mine=true/);
});
