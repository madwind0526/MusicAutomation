import http from "node:http";
import https from "node:https";

/**
 * A small fetch for requests that may be answered minutes later. SongYUE2 answers a generate request only when the
 * song is finished, and the built-in fetch gives up after 5 minutes without response headers (a connection error that
 * looked like "SongYUE2 is down" while the server was still rendering). node:http has no such limit, so the wait ends
 * only when SongYUE2 answers, the socket breaks, or the caller aborts.
 *
 * It implements just what the SongYUE2 client reads: ok, status, headers.get(), text() and json().
 */
export function longFetch(url, { method = "GET", headers = {}, body, signal } = {}) {
  return new Promise((resolve, reject) => {
    const target = url instanceof URL ? url : new URL(String(url));
    const transport = target.protocol === "https:" ? https : http;
    const payload = body === undefined || body === null ? null : Buffer.from(typeof body === "string" ? body : String(body));
    const sendHeaders = { ...headers };
    if (payload) sendHeaders["content-length"] = String(payload.byteLength);

    const abortError = () => Object.assign(new Error("The operation was aborted."), { name: "AbortError" });
    if (signal?.aborted) {
      reject(abortError());
      return;
    }

    const request = transport.request(target, { method, headers: sendHeaders }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("error", reject);
      response.on("end", () => {
        signal?.removeEventListener("abort", onAbort);
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({
          ok: response.statusCode >= 200 && response.statusCode < 300,
          status: response.statusCode,
          headers: { get: (name) => response.headers[String(name).toLowerCase()] ?? null },
          text: async () => text,
          json: async () => JSON.parse(text),
        });
      });
    });

    function onAbort() {
      request.destroy();
      reject(abortError());
    }
    signal?.addEventListener("abort", onAbort, { once: true });

    request.on("error", (error) => {
      signal?.removeEventListener("abort", onAbort);
      reject(error);
    });
    request.end(payload ?? undefined);
  });
}
