import { SongYueError, toPublicError } from "./errors.mjs";

function sendJson(response, status, body) {
  const json = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(json),
  });
  response.end(json);
}

async function readJson(request, limit = 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) {
      throw new SongYueError("요청 데이터가 너무 큽니다.", {
        code: "REQUEST_TOO_LARGE",
        status: 413,
      });
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw new SongYueError("JSON 요청 형식이 올바르지 않습니다.", {
      code: "INVALID_JSON",
      status: 400,
    });
  }
}

export function createSongYueRouter({ client, jobManager, routePrefix = "/api/songyue" } = {}) {
  if (!client || !jobManager) throw new TypeError("client and jobManager are required");

  return async function handleSongYueRoute(request, response) {
    const url = new URL(request.url, "http://127.0.0.1");
    if (!url.pathname.startsWith(routePrefix)) return false;

    try {
      if (request.method === "GET" && url.pathname === `${routePrefix}/health`) {
        const health = await client.health();
        sendJson(response, 200, { ok: true, apiUrl: client.baseUrl, songYue: health });
        return true;
      }

      if (request.method === "GET" && url.pathname === `${routePrefix}/jobs`) {
        sendJson(response, 200, { jobs: jobManager.list() });
        return true;
      }

      if (request.method === "POST" && url.pathname === `${routePrefix}/jobs`) {
        const job = jobManager.enqueue(await readJson(request));
        sendJson(response, 202, { job });
        return true;
      }

      const match = url.pathname.match(new RegExp(`^${routePrefix}/jobs/([^/]+)$`));
      if (match && request.method === "GET") {
        const job = jobManager.get(decodeURIComponent(match[1]));
        if (!job) throw new SongYueError("음악 생성 작업을 찾을 수 없습니다.", { code: "JOB_NOT_FOUND", status: 404 });
        sendJson(response, 200, { job });
        return true;
      }

      if (match && request.method === "DELETE") {
        const job = jobManager.cancel(decodeURIComponent(match[1]));
        if (!job) throw new SongYueError("음악 생성 작업을 찾을 수 없습니다.", { code: "JOB_NOT_FOUND", status: 404 });
        sendJson(response, 200, { job });
        return true;
      }

      sendJson(response, 404, { error: "SongYUE2 API 경로를 찾을 수 없습니다.", code: "ROUTE_NOT_FOUND" });
      return true;
    } catch (error) {
      sendJson(response, error?.status ?? 500, toPublicError(error));
      return true;
    }
  };
}
