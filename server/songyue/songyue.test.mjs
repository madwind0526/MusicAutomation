import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { SongYueClient } from "./client.mjs";
import { SongYueJobManager } from "./job-manager.mjs";
import {
  allocateOutputPath,
  defaultOutputRoot,
  fileDateStamp,
  nextSerialFromNames,
  sidecarFileName,
} from "./output-path.mjs";
import { buildSongYuePayload, normalizeGenerationRequest, readInstrumentalLyric } from "./request.mjs";
import { SongYueError } from "./errors.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

test("generation request applies product defaults", () => {
  const request = normalizeGenerationRequest({
    lyric: "[Verse]\n테스트 가사",
    style: "Korean pop",
  });

  assert.equal(request.mode, "melody");
  assert.equal(request.count, 1);
  assert.equal(request.loraEnabled, false);
  assert.equal(request.loraStrength, 0.7);
  assert.equal(request.aiPolish, true);
  assert.equal(request.postprocess, true);
  assert.equal(request.postprocessPreset, "mastering-1");
  assert.equal(request.outputFormat, "mp4");
});

test("instrumental mode sends the instrumental lyric template and selects one of four styles", () => {
  const request = normalizeGenerationRequest({
    mode: "instrumental",
    count: 3,
    styles: ["재즈", "록", "앰비언트", "클래식"],
    selectedStyleIndex: 2,
    loraEnabled: true,
    loraName: "ambient-lora",
  });

  // SongYUE2 needs the section markers, so the fixed template is sent rather than an empty lyric.
  assert.equal(request.lyric, readInstrumentalLyric());
  assert.match(request.lyric, /\[Verse 1\]/);
  assert.equal(request.style, "앰비언트");
  assert.equal(request.styleIndex, 2);
  assert.equal(request.count, 3);
});

test("invalid LoRA configuration is rejected", () => {
  assert.throws(
    () => normalizeGenerationRequest({ lyric: "가사", style: "스타일", loraEnabled: true }),
    (error) => error instanceof SongYueError && error.status === 400,
  );
});

test("payload omits disabled LoRA and postprocess preset", () => {
  const request = normalizeGenerationRequest({
    lyric: "가사",
    style: "스타일",
    postprocess: false,
    loraEnabled: false,
  });
  const payload = buildSongYuePayload(request, { folder: "C:\\Music", fileName: "0001.mp4" });

  assert.equal(payload.responseMode, "path");
  assert.equal(payload.fileName, "0001.mp4");
  assert.equal("loraName" in payload, false);
  assert.equal("postprocessPreset" in payload, false);
});

test("date and serial naming are deterministic", () => {
  assert.equal(fileDateStamp(new Date(2026, 8, 29, 23, 59)), "260929");
  // Serials are per-day and shared across formats, and the sidecars must not inflate the counter.
  assert.equal(nextSerialFromNames(["260929-1.mp4", "260929-2.wav", "notes.txt"]), 3);
  assert.equal(nextSerialFromNames(["260929-1.mp4", "260929-1-lyric.txt", "260929-1-style.txt"]), 2);
  assert.equal(nextSerialFromNames([]), 1);
});

test("a song is written as YYMMDD-serial with lyric and style sidecars", async () => {
  const written = [];
  const result = await allocateOutputPath({
    outputRoot: "C:\\Output",
    outputFormat: "mp4",
    date: new Date(2026, 8, 29, 12, 0),
    fs: {
      mkdir: async () => {},
      readdir: async () => written.slice(),
    },
  });

  assert.equal(result.fileName, "260929-1.mp4");
  assert.equal(result.path, path.join("C:\\Output", "260929-1.mp4"));
  assert.equal(sidecarFileName(result.stem, "lyric"), "260929-1-lyric.txt");
  assert.equal(sidecarFileName(result.stem, "style"), "260929-1-style.txt");
});

test("the default output folder is this project's own output directory", () => {
  assert.equal(defaultOutputRoot(), path.resolve(ROOT, "output"));
});

test("SongYue client accepts a full external endpoint as its base URL", async () => {
  let requestedUrl;
  const client = new SongYueClient({
    baseUrl: "http://127.0.0.1:4311/api/external/generate",
    fetchImpl: async (url) => {
      requestedUrl = String(url);
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });

  await client.health();
  assert.equal(requestedUrl, "http://127.0.0.1:4311/api/health");
});

test("job manager generates requested songs sequentially", async () => {
  const calls = [];
  let active = 0;
  let highestActive = 0;
  const client = {
    async generate(payload) {
      active += 1;
      highestActive = Math.max(highestActive, active);
      calls.push(payload);
      await Promise.resolve();
      active -= 1;
      return {
        status: "completed",
        output: {
          path: `${payload.outputFolder}\\${payload.fileName}`,
          fileName: payload.fileName,
          format: payload.outputFormat,
        },
        warnings: [],
      };
    },
  };
  let serial = 0;
  const manager = new SongYueJobManager({
    client,
    createId: (() => {
      let id = 0;
      return () => `job-${++id}`;
    })(),
    allocateOutput: async ({ outputFormat }) => {
      serial += 1;
      const fileName = `${String(serial).padStart(4, "0")}.${outputFormat}`;
      return { folder: "C:\\Output\\26-09-29", fileName, path: `C:\\Output\\26-09-29\\${fileName}` };
    },
  });

  const first = manager.enqueue({ lyric: "첫 가사", style: "첫 스타일", count: 2 });
  const second = manager.enqueue({ lyric: "둘째 가사", style: "둘째 스타일", count: 2 });
  await manager.waitForIdle();

  assert.equal(highestActive, 1);
  assert.equal(calls.length, 4);
  assert.deepEqual(calls.map((call) => call.fileName), ["0001.mp4", "0002.mp4", "0003.mp4", "0004.mp4"]);
  assert.equal(manager.get(first.id).status, "completed");
  assert.equal(manager.get(second.id).progress.completed, 2);
});

test("job manager retries SongYUE busy responses", async () => {
  let attempts = 0;
  const manager = new SongYueJobManager({
    client: {
      async generate(payload) {
        attempts += 1;
        if (attempts === 1) throw new SongYueError("사용 중", { code: "SONGYUE_BUSY", status: 409 });
        return {
          status: "completed",
          output: { path: payload.fileName, fileName: payload.fileName, format: payload.outputFormat },
        };
      },
    },
    allocateOutput: async () => ({ folder: "C:\\Output", fileName: "0001.mp4", path: "C:\\Output\\0001.mp4" }),
    sleep: async () => {},
    busyRetryDelayMs: 0,
  });

  const job = manager.enqueue({ lyric: "가사", style: "스타일" });
  await manager.waitForIdle();
  assert.equal(attempts, 2);
  assert.equal(manager.get(job.id).status, "completed");
});

function stubClient() {
  return {
    async generate(payload) {
      return {
        status: "completed",
        output: { path: payload.fileName, fileName: payload.fileName, format: payload.outputFormat },
      };
    },
  };
}

function countingAllocator() {
  let serial = 0;
  return async ({ outputFormat }) => {
    serial += 1;
    const fileName = `${String(serial).padStart(4, "0")}.${outputFormat}`;
    return { folder: "C:\\Output", fileName, path: `C:\\Output\\${fileName}` };
  };
}

test("every finished song is uploaded before the next generation starts", async () => {
  const events = [];
  let serial = 0;
  const manager = new SongYueJobManager({
    client: {
      async generate(payload) {
        events.push(`generate:${payload.fileName}`);
        return {
          status: "completed",
          output: { path: payload.fileName, fileName: payload.fileName, format: payload.outputFormat },
        };
      },
    },
    allocateOutput: async ({ outputFormat }) => {
      serial += 1;
      const fileName = `${String(serial).padStart(4, "0")}.${outputFormat}`;
      return { folder: "C:\\Output", fileName, path: `C:\\Output\\${fileName}` };
    },
    uploadSong: async (result) => {
      events.push(`upload:${result.sequence}`);
      return { accountId: "youtube-1", accountLabel: "채널 하나", videoId: `vid-${result.sequence}`, url: "u" };
    },
  });

  const job = manager.enqueue({ lyric: "가사", style: "스타일", count: 3 });
  await manager.waitForIdle();

  // Serialised generation is the whole point: SongYUE2 renders one song at a time, so an upload
  // for song N must land before song N+1 is requested.
  assert.deepEqual(events, [
    "generate:0001.mp4",
    "upload:1",
    "generate:0002.mp4",
    "upload:2",
    "generate:0003.mp4",
    "upload:3",
  ]);
  const finished = manager.get(job.id);
  assert.equal(finished.status, "completed");
  assert.deepEqual(finished.results.map((result) => result.upload.videoId), ["vid-1", "vid-2", "vid-3"]);
});

test("a failed upload is recorded on the song instead of aborting the batch", async () => {
  const manager = new SongYueJobManager({
    client: stubClient(),
    allocateOutput: countingAllocator(),
    uploadSong: async (result) => {
      if (result.sequence === 1) {
        // Mirrors YouTubeUploader.refreshAccessToken, which raises a typed error so the reason
        // survives toPublicError instead of being masked as an unknown failure.
        throw new SongYueError("YouTube 로그인 갱신에 실패했습니다 (401): invalid_grant", {
          code: "YOUTUBE_TOKEN_REFRESH_FAILED",
          status: 502,
        });
      }
      return { accountId: "youtube-1", accountLabel: "채널 하나", videoId: "vid-2", url: "u" };
    },
  });

  const job = manager.enqueue({ lyric: "가사", style: "스타일", count: 2 });
  await manager.waitForIdle();

  const finished = manager.get(job.id);
  assert.equal(finished.status, "completed");
  assert.equal(finished.results.length, 2, "the second song is still generated after an upload failure");
  assert.match(finished.results[0].upload.error, /401/);
  assert.equal(finished.results[1].upload.videoId, "vid-2");
});

test("the job meta block carries the chosen YouTube accounts through to the upload hook", async () => {
  const seen = [];
  const manager = new SongYueJobManager({
    client: stubClient(),
    allocateOutput: countingAllocator(),
    uploadSong: async (result, job) => {
      seen.push(job.meta.youtubeAccountIds);
      return null;
    },
  });

  manager.enqueue({
    lyric: "가사",
    style: "스타일",
    count: 2,
    meta: { youtubeAccountIds: ["youtube-2", "youtube-5"] },
  });
  await manager.waitForIdle();

  assert.deepEqual(seen, [["youtube-2", "youtube-5"], ["youtube-2", "youtube-5"]]);
});

test("취소는 대기 중인 작업을 즉시 종료한다", async () => {
  const manager = new SongYueJobManager({ client: stubClient(), allocateOutput: countingAllocator() });

  const second = manager.enqueue({ lyric: "가사", style: "스타일" });
  const cancelled = manager.cancel(second.id);

  assert.equal(cancelled.status, "cancelled");
  assert.equal(manager.get(second.id).status, "cancelled");
});

test("취소 요청은 실행 중인 작업을 중단시킨다", async () => {
  let signalWhenGenerating;
  const manager = new SongYueJobManager({
    client: {
      generate: (payload, { signal }) =>
        new Promise((resolve, reject) => {
          signalWhenGenerating = signal;
          signal.addEventListener("abort", () => reject(new SongYueError("취소됨", { code: "GENERATION_CANCELLED", status: 409 })));
        }),
    },
    allocateOutput: countingAllocator(),
  });

  const job = manager.enqueue({ lyric: "가사", style: "스타일" });
  await Promise.resolve();
  await Promise.resolve();
  manager.cancel(job.id);
  await manager.waitForIdle();

  assert.equal(manager.get(job.id).status, "cancelled");
  assert.ok(signalWhenGenerating.aborted);
});

test("이미 끝난 작업은 취소해도 상태가 그대로다", async () => {
  const manager = new SongYueJobManager({ client: stubClient(), allocateOutput: countingAllocator() });

  const job = manager.enqueue({ lyric: "가사", style: "스타일" });
  await manager.waitForIdle();
  const result = manager.cancel(job.id);

  assert.equal(result.status, "completed");
});

test("없는 작업을 취소하거나 다시 시도하면 null을 돌려준다", () => {
  const manager = new SongYueJobManager({ client: stubClient(), allocateOutput: countingAllocator() });

  assert.equal(manager.cancel("job-없음"), null);
  assert.equal(manager.retry("job-없음"), null);
});

test("다시 시도는 같은 요청으로 새 작업을 만든다", async () => {
  const requests = [];
  const manager = new SongYueJobManager({
    client: {
      async generate(payload) {
        requests.push(payload);
        if (requests.length === 1) throw new SongYueError("실패", { code: "SONGYUE_FAILED", status: 500 });
        return { status: "completed", output: { path: payload.fileName, fileName: payload.fileName, format: payload.outputFormat } };
      },
    },
    allocateOutput: countingAllocator(),
  });

  const job = manager.enqueue({ lyric: "가사", style: "스타일", meta: { youtubeAccountIds: ["youtube-1"] } });
  await manager.waitForIdle();
  assert.equal(manager.get(job.id).status, "failed");

  const retried = manager.retry(job.id);
  assert.notEqual(retried.id, job.id);
  await manager.waitForIdle();

  assert.equal(manager.get(retried.id).status, "completed");
  assert.equal(requests.length, 2);
  assert.equal(requests[0].lyric, requests[1].lyric);
});

test("진행 중인 작업은 다시 시도할 수 없다", async () => {
  const manager = new SongYueJobManager({
    client: { generate: () => new Promise(() => {}) },
    allocateOutput: countingAllocator(),
  });

  const job = manager.enqueue({ lyric: "가사", style: "스타일" });
  await Promise.resolve();

  assert.equal(manager.retry(job.id), null);
});
