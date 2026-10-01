import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { SongYueClient } from "./client.mjs";
import { SongYueJobManager } from "./job-manager.mjs";
import { createJobStore } from "./job-store.mjs";
import {
  allocateOutputPath,
  defaultOutputRoot,
  fileDateStamp,
  nextSerialFromNames,
  sidecarFileName,
} from "./output-path.mjs";
import { INSTRUMENTAL_LORA, buildSongYuePayload, normalizeGenerationRequest, readInstrumentalLyric } from "./request.mjs";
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

test("instrumental songs always use exactly one instrumental LoRA", () => {
  const plain = normalizeGenerationRequest({ mode: "instrumental", style: "재즈" });
  assert.equal(plain.loraEnabled, true);
  assert.equal(plain.loraName, INSTRUMENTAL_LORA.name);
  assert.equal(plain.loraStrength, 1);

  // The chosen instrumental LoRA and strength are used as given; a bad strength falls back to 1.
  const chosen = normalizeGenerationRequest({ mode: "instrumental", style: "재즈", instrumentalLora: { name: "instrumental", strength: 0.6 } });
  assert.equal(chosen.loraName, "instrumental");
  assert.equal(chosen.loraStrength, 0.6);
  assert.equal(normalizeGenerationRequest({ mode: "instrumental", style: "재즈", instrumentalLora: { name: "instrumental", strength: 9 } }).loraStrength, 1);
  assert.equal(normalizeGenerationRequest({ mode: "instrumental", style: "재즈", instrumentalLora: { name: "  " } }).loraName, INSTRUMENTAL_LORA.name);

  // The ordinary LoRA fields of the form are ignored for instrumental songs.
  const overridden = normalizeGenerationRequest({ mode: "instrumental", style: "재즈", loraEnabled: false, loraName: "other", loraStrength: 0.3 });
  assert.equal(overridden.loraName, INSTRUMENTAL_LORA.name);
  assert.equal(overridden.loraStrength, 1);

  const payload = buildSongYuePayload(plain, { folder: "C:\\Music", fileName: "0001.mp4" });
  assert.equal(payload.loraName, INSTRUMENTAL_LORA.name);
  assert.equal(payload.loraStrength, 1);

  // Songs with vocals keep whatever the form chose.
  assert.equal(normalizeGenerationRequest({ lyric: "가사", style: "스타일" }).loraEnabled, false);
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

test("the job meta block carries the song track through to the upload hook", async () => {
  const seen = [];
  const manager = new SongYueJobManager({
    client: stubClient(),
    allocateOutput: countingAllocator(),
    uploadSong: async (result, job) => {
      seen.push(job.meta.language);
      return null;
    },
  });

  manager.enqueue({
    lyric: "가사",
    style: "스타일",
    count: 2,
    meta: { language: "en" },
  });
  await manager.waitForIdle();

  assert.deepEqual(seen, ["en", "en"]);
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

  const job = manager.enqueue({ lyric: "가사", style: "스타일", meta: { language: "ko" } });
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

// ---------- persistence, upload retry, removal ----------

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";

function tempStore() {
  return createJobStore(path.join(mkdtempSync(path.join(tmpdir(), "music-automation-jobs-")), "jobs.json"));
}

test("작업 목록은 재시작해도 남는다", async () => {
  const store = tempStore();
  const first = new SongYueJobManager({ client: stubClient(), allocateOutput: countingAllocator(), store });
  const job = first.enqueue({ lyric: "가사", style: "스타일", title: "저장될 곡", meta: { language: "en" } });
  await first.waitForIdle();

  const second = new SongYueJobManager({ client: stubClient(), allocateOutput: countingAllocator(), store });
  const restored = second.get(job.id);
  assert.equal(restored.status, "completed");
  assert.equal(restored.title, "저장될 곡");
  assert.equal(restored.language, "en");
  assert.equal(restored.results.length, 1);
});

test("재시작 때 진행 중이던 작업은 중단된 실패 작업으로 돌아오고 다시 시도할 수 있다", async () => {
  const store = tempStore();
  const first = new SongYueJobManager({ client: { generate: () => new Promise(() => {}) }, allocateOutput: countingAllocator(), store });
  const job = first.enqueue({ lyric: "가사", style: "스타일", count: 2 });
  await Promise.resolve();
  await first.persistChain;
  await Promise.resolve();
  await first.persistChain;

  const second = new SongYueJobManager({ client: stubClient(), allocateOutput: countingAllocator(), store });
  const restored = second.get(job.id);
  assert.equal(restored.status, "failed");
  assert.equal(restored.error.code, "JOB_INTERRUPTED");

  const retried = second.retry(job.id);
  await second.waitForIdle();
  assert.equal(second.get(retried.id).status, "completed");
});

test("업로드에 실패했던 곡만 다시 올린다", async () => {
  let attempts = 0;
  const uploaded = [];
  const manager = new SongYueJobManager({
    client: stubClient(),
    allocateOutput: countingAllocator(),
    uploadSong: async (result) => {
      attempts += 1;
      if (attempts === 1) throw new SongYueError("일시 오류", { code: "YOUTUBE_UPLOAD_FAILED", status: 502 });
      uploaded.push(result.sequence);
      return { accountId: "youtube-1", accountLabel: "채널", videoId: `vid-${result.sequence}`, url: "u" };
    },
  });
  const job = manager.enqueue({ lyric: "가사", style: "스타일", count: 2 });
  await manager.waitForIdle();
  assert.equal(manager.get(job.id).results[0].upload.videoId, null);

  const started = manager.uploadPending(job.id);
  assert.equal(started.uploadingPending, true);
  await manager.waitForIdle();

  const after = manager.get(job.id);
  assert.deepEqual(after.results.map((result) => result.upload.videoId), ["vid-1", "vid-2"]);
  // Song 2 went up during the first run; only song 1, which failed, is uploaded again.
  assert.deepEqual(uploaded, [2, 1]);
  assert.equal(after.uploadingPending, false);
});

test("올릴 곡이 없거나 진행 중인 작업은 업로드를 시작하지 않는다", async () => {
  const manager = new SongYueJobManager({
    client: stubClient(),
    allocateOutput: countingAllocator(),
    uploadSong: async (result) => ({ accountId: "a", accountLabel: "채널", videoId: `v${result.sequence}`, url: "u" }),
  });
  const job = manager.enqueue({ lyric: "가사", style: "스타일" });
  assert.equal(manager.uploadPending(job.id), null, "still queued");
  await manager.waitForIdle();
  assert.equal(manager.uploadPending(job.id), null, "everything is already uploaded");
});

test("끝난 작업만 목록에서 지울 수 있다", async () => {
  const manager = new SongYueJobManager({ client: { generate: () => new Promise(() => {}) }, allocateOutput: countingAllocator() });
  const running = manager.enqueue({ lyric: "가사", style: "스타일" });
  await Promise.resolve();
  assert.equal(manager.remove(running.id), false);
  assert.equal(manager.remove("없음"), null);

  const done = new SongYueJobManager({ client: stubClient(), allocateOutput: countingAllocator() });
  const finished = done.enqueue({ lyric: "가사", style: "스타일" });
  await done.waitForIdle();
  assert.equal(done.remove(finished.id), true);
  assert.equal(done.get(finished.id), null);
});

// ---------- own album picture: audio first, video composed here ----------

test("영상 합성기가 있으면 오디오로 만들고 곡마다 영상으로 합친다", async () => {
  const requested = [];
  const composed = [];
  const manager = new SongYueJobManager({
    client: {
      async generate(payload) {
        requested.push(payload.outputFormat);
        return { status: "completed", output: { path: `C:/Output/${payload.fileName}`, fileName: payload.fileName, format: payload.outputFormat } };
      },
    },
    allocateOutput: async ({ outputFormat }) => ({ folder: "C:/Output", fileName: `0001.${outputFormat}`, path: `C:/Output/0001.${outputFormat}`, stem: "0001" }),
    composeVideo: async ({ audioPath, outputPath, sequence }) => {
      composed.push({ audioPath, outputPath, sequence });
      return { source: "web" };
    },
  });

  const job = manager.enqueue({ lyric: "가사", style: "스타일", outputFormat: "mp4", count: 2 });
  await manager.waitForIdle();

  assert.deepEqual(requested, ["wav", "wav"], "SongYUE2 only renders the audio");
  const finished = manager.get(job.id);
  assert.equal(finished.status, "completed");
  assert.equal(finished.results[0].format, "mp4");
  assert.equal(finished.results[0].fileName, "0001.mp4");
  assert.equal(finished.results[0].coverSource, "web");
  assert.deepEqual(composed.map((entry) => entry.sequence), [1, 2]);
});

test("mp3나 wav로 만들 때는 영상 합성을 건너뛴다", async () => {
  let composeCalls = 0;
  const manager = new SongYueJobManager({
    client: stubClient(),
    allocateOutput: countingAllocator(),
    composeVideo: async () => { composeCalls += 1; return {}; },
  });
  const job = manager.enqueue({ lyric: "가사", style: "스타일", outputFormat: "mp3" });
  await manager.waitForIdle();

  assert.equal(composeCalls, 0);
  assert.equal(manager.get(job.id).results[0].format, "mp3");
});

test("영상 합성이 실패해도 곡은 남고 사유가 경고로 기록된다", async () => {
  const manager = new SongYueJobManager({
    client: stubClient(),
    allocateOutput: async ({ outputFormat }) => ({ folder: "C:/Output", fileName: `0001.${outputFormat}`, path: `C:/Output/0001.${outputFormat}`, stem: "0001" }),
    composeVideo: async () => { throw new Error("표지 이미지를 만들지 못했습니다."); },
  });
  const job = manager.enqueue({ lyric: "가사", style: "스타일", outputFormat: "mp4" });
  await manager.waitForIdle();

  const finished = manager.get(job.id);
  assert.equal(finished.status, "completed");
  assert.equal(finished.results[0].format, "wav");
  assert.match(finished.results[0].warnings.join(" "), /영상 만들기 실패/);
});

// ---------- song numbers never repeat ----------

test("가사·스타일 파일만 남아 있어도 그 번호는 다시 쓰지 않는다", () => {
  assert.equal(nextSerialFromNames(["261001-17-lyric.txt", "261001-17-style.txt"]), 18);
});

test("보관 폴더에 있는 곡의 번호와 지금까지 쓴 가장 큰 번호도 건너뛴다", async () => {
  const fakeFs = (folders) => ({
    mkdir: async () => {},
    readdir: async (folder) => {
      if (!(folder in folders)) throw new Error("ENOENT");
      return [...folders[folder]];
    },
  });
  const folders = { out: ["260930-3.mp4"], archive: ["260930-17.mp4", "260930-17-lyric.txt"] };

  const day = new Date(2026, 8, 30);

  const withArchive = await allocateOutputPath({ outputRoot: "out", outputFormat: "mp4", date: day, fs: fakeFs(folders), extraRoots: ["archive", "missing"] });
  assert.equal(withArchive.serial, 18);

  const withFloor = await allocateOutputPath({ outputRoot: "out", outputFormat: "mp4", date: day, fs: fakeFs(folders), minSerial: 40 });
  assert.equal(withFloor.serial, 41);
});

test("번호는 날짜마다 1부터 다시 시작한다", async () => {
  const fakeFs = (names) => ({ mkdir: async () => {}, readdir: async () => [...names] });
  const names = ["260930-1.mp4", "260930-2.mp4", "260930-17-lyric.txt", "261001-1.mp4", "261001-2-style.txt"];

  const newDay = await allocateOutputPath({ outputRoot: "out", outputFormat: "mp4", date: new Date(2026, 9, 2), fs: fakeFs(names) });
  assert.equal(newDay.stem, "261002-1");

  const sameDay = await allocateOutputPath({ outputRoot: "out", outputFormat: "mp4", date: new Date(2026, 9, 1), fs: fakeFs(names) });
  assert.equal(sameDay.stem, "261001-3", "a day keeps counting up");

  const earlierDay = await allocateOutputPath({ outputRoot: "out", outputFormat: "mp4", date: new Date(2026, 8, 30), fs: fakeFs(names) });
  assert.equal(earlierDay.stem, "260930-18");
});

test("어제까지 쓴 가장 큰 번호는 오늘의 번호에 영향을 주지 않는다", async () => {
  const fakeFs = { mkdir: async () => {}, readdir: async () => ["260930-9.mp4"] };
  const today = await allocateOutputPath({ outputRoot: "out", outputFormat: "mp4", date: new Date(2026, 9, 1), fs: fakeFs, minSerial: 0 });
  assert.equal(today.serial, 1);
});

test("날짜를 주지 않으면 모든 날짜를 합쳐서 센다", () => {
  assert.equal(nextSerialFromNames(["260930-5.mp4", "261001-9.mp4"]), 10);
  assert.equal(nextSerialFromNames(["260930-5.mp4", "261001-9.mp4"], "260930"), 6);
  assert.equal(nextSerialFromNames(["260930-5.mp4"], "261005"), 1);
});
