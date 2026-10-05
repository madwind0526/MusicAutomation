import { SongYueError } from "./errors.mjs";
import { longFetch } from "./long-fetch.mjs";

const DEFAULT_BASE_URL = "http://127.0.0.1:4311";

function endpointUrl(baseUrl, endpoint) {
  let parsed;
  try {
    parsed = new URL(baseUrl || DEFAULT_BASE_URL);
  } catch {
    throw new SongYueError("SongYUE2 API 주소가 올바르지 않습니다.", {
      code: "INVALID_SONGYUE_URL",
      status: 400,
    });
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new SongYueError("SongYUE2 API 주소는 HTTP 또는 HTTPS 주소여야 합니다.", {
      code: "INVALID_SONGYUE_URL",
      status: 400,
    });
  }
  let pathname = parsed.pathname.replace(/\/+$/, "");
  if (pathname.endsWith("/api/external/generate")) {
    pathname = pathname.slice(0, -"/api/external/generate".length);
  } else if (pathname.endsWith("/api")) {
    pathname = pathname.slice(0, -"/api".length);
  }
  parsed.pathname = `${pathname}/api/${endpoint}`.replace(/\/+/g, "/");
  parsed.search = "";
  parsed.hash = "";
  return parsed;
}

async function readResponse(response) {
  const type = response.headers.get("content-type") ?? "";
  if (type.includes("application/json")) return response.json();
  const text = await response.text();
  return text ? { error: text } : {};
}

export class SongYueClient {
  // longFetch, not the global fetch: a song can take longer than the 5 minutes after which fetch drops the request.
  constructor({ baseUrl = process.env.SONGYUE_API_URL || DEFAULT_BASE_URL, fetchImpl = longFetch } = {}) {
    if (typeof fetchImpl !== "function") throw new TypeError("fetchImpl must be a function");
    this.baseUrl = baseUrl;
    this.fetchImpl = fetchImpl;
  }

  setBaseUrl(baseUrl) {
    endpointUrl(baseUrl, "health");
    this.baseUrl = baseUrl;
  }

  async health({ signal } = {}) {
    let response;
    try {
      response = await this.fetchImpl(endpointUrl(this.baseUrl, "health"), { signal });
    } catch (error) {
      throw this.#connectionError(error);
    }
    const body = await readResponse(response);
    if (!response.ok) {
      throw new SongYueError(body.error || "SongYUE2 서버 상태를 확인하지 못했습니다.", {
        code: "SONGYUE_HEALTH_FAILED",
        status: 502,
        details: { upstreamStatus: response.status },
      });
    }
    return body;
  }

  async generate(payload, { signal } = {}) {
    let response;
    try {
      response = await this.fetchImpl(endpointUrl(this.baseUrl, "external/generate"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal,
      });
    } catch (error) {
      throw this.#connectionError(error);
    }

    const body = await readResponse(response);
    if (!response.ok) {
      const busy = response.status === 409;
      throw new SongYueError(
        body.error || (busy ? "SongYUE2가 다른 곡을 생성하고 있습니다." : "SongYUE2 음악 생성에 실패했습니다."),
        {
          code: busy ? "SONGYUE_BUSY" : "SONGYUE_GENERATION_FAILED",
          status: busy ? 409 : 502,
          details: { upstreamStatus: response.status },
        },
      );
    }
    if (body?.status !== "completed" || !body?.output?.path) {
      throw new SongYueError("SongYUE2가 완성 파일 경로를 반환하지 않았습니다.", {
        code: "INVALID_SONGYUE_RESPONSE",
        status: 502,
      });
    }
    return body;
  }

  #connectionError(error) {
    if (error?.name === "AbortError") {
      return new SongYueError("음악 생성이 취소되었습니다.", {
        code: "GENERATION_CANCELLED",
        status: 409,
        cause: error,
      });
    }
    return new SongYueError("SongYUE2 서버에 연결할 수 없습니다. API 주소와 서버 상태를 확인해 주세요.", {
      code: "SONGYUE_UNREACHABLE",
      status: 502,
      cause: error,
    });
  }
}

export { DEFAULT_BASE_URL };
