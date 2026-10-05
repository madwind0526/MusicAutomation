import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";

import { SongYueClient } from "./client.mjs";
import { longFetch } from "./long-fetch.mjs";

/** A local stand-in for SongYUE2: answers after `delayMs`, the way a render answers only when it is done. */
function startServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

test("긴 요청도 응답이 올 때까지 기다렸다가 ok·status·headers·json을 돌려준다", async () => {
  const { server, url } = await startServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const received = Buffer.concat(chunks).toString("utf8");
      setTimeout(() => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ status: "completed", echo: received }));
      }, 300);
    });
  });
  try {
    const reply = await longFetch(`${url}/api/external/generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ style: "한글" }),
    });
    assert.equal(reply.ok, true);
    assert.equal(reply.status, 200);
    assert.equal(reply.headers.get("Content-Type"), "application/json");
    assert.deepEqual(await reply.json(), { status: "completed", echo: '{"style":"한글"}' });
  } finally {
    server.close();
  }
});

test("4xx 응답은 ok가 false이고 본문을 읽을 수 있다", async () => {
  const { server, url } = await startServer((request, response) => {
    response.writeHead(409, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "다른 곡을 생성하고 있습니다." }));
  });
  try {
    const reply = await longFetch(url);
    assert.equal(reply.ok, false);
    assert.equal(reply.status, 409);
    assert.equal((await reply.json()).error, "다른 곡을 생성하고 있습니다.");
  } finally {
    server.close();
  }
});

test("중단 신호를 보내면 AbortError로 끝나고 SongYueClient가 취소로 알린다", async () => {
  const { server, url } = await startServer(() => {
    // Never answers: the render is still running when the user cancels.
  });
  try {
    const controller = new AbortController();
    const client = new SongYueClient({ baseUrl: url });
    const pending = client.generate({ lyric: "가사", style: "스타일" }, { signal: controller.signal });
    setTimeout(() => controller.abort(), 100);
    await assert.rejects(pending, (error) => error.code === "GENERATION_CANCELLED");
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
});

test("이미 중단된 신호로는 요청을 보내지 않는다", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(longFetch("http://127.0.0.1:9/never", { signal: controller.signal }), (error) => error.name === "AbortError");
});

test("서버가 꺼져 있으면 연결 오류로 알린다", async () => {
  const { server, url } = await startServer(() => {});
  await new Promise((resolve) => server.close(resolve));
  const client = new SongYueClient({ baseUrl: url });
  await assert.rejects(client.generate({ lyric: "가사", style: "스타일" }), (error) => error.code === "SONGYUE_UNREACHABLE");
});

test("SongYueClient는 기본으로 시간제한 없는 전송을 쓰고 생성 결과를 읽는다", async () => {
  const { server, url } = await startServer((request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ status: "completed", output: { path: "C:/Music/1.wav", fileName: "1.wav", format: "wav" } }));
  });
  try {
    const result = await new SongYueClient({ baseUrl: url }).generate({ lyric: "가사", style: "스타일" });
    assert.equal(result.output.path, "C:/Music/1.wav");
  } finally {
    server.close();
  }
});
