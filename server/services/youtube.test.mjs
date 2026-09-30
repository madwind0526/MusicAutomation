import assert from "node:assert/strict";
import test from "node:test";
import { isYouTubeVideoFile } from "./youtube.mjs";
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
  assert.equal(scopes.length, 2);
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
