import { randomUUID } from "node:crypto";
import path from "node:path";
import { allocateOutputPath } from "./output-path.mjs";
import { buildSongYuePayload, normalizeGenerationRequest } from "./request.mjs";
import { SongYueError, toPublicError } from "./errors.mjs";

const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function cloneSong(song) {
  return song ? { ...song } : null;
}

function cloneJob(job) {
  return {
    id: job.id,
    status: job.status,
    title: job.request.title ?? null,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    completedAt: job.completedAt,
    progress: { ...job.progress },
    selectedStyle: {
      value: job.request.style,
      index: job.request.styleIndex,
      candidates: [...job.request.styleCandidates],
    },
    mode: job.request.mode,
    outputFormat: job.request.outputFormat,
    language: job.meta?.language ?? null,
    uploadingPending: Boolean(job.uploadingPending),
    results: job.results.map((result) => ({ ...result, upload: cloneSong(result.upload) })),
    error: job.error ? { ...job.error } : null,
  };
}

const TERMINAL_STATUSES = ["completed", "failed", "cancelled"];

// Everything a job needs to be shown again or retried after a restart. The abort controller and the
// cancel flag only mean something while the process that started the work is alive.
function serializeJob(job) {
  const { id, request, meta, status, createdAt, startedAt, completedAt, progress, results, error } = job;
  return { id, request, meta, status, createdAt, startedAt, completedAt, progress, results, error };
}

export class SongYueJobManager {
  constructor({
    client,
    allocateOutput = allocateOutputPath,
    now = () => new Date(),
    createId = randomUUID,
    sleep = wait,
    busyRetryDelayMs = 15_000,
    maxBusyRetries = 20,
    maxHistory = 100,
    uploadSong = null,
    writeSidecars = null,
    composeVideo = null,
    store = null,
    onUpdate,
  } = {}) {
    if (!client || typeof client.generate !== "function") {
      throw new TypeError("SongYueJobManager requires a SongYue client");
    }
    if (uploadSong !== null && typeof uploadSong !== "function") {
      throw new TypeError("uploadSong must be a function");
    }
    if (writeSidecars !== null && typeof writeSidecars !== "function") {
      throw new TypeError("writeSidecars must be a function");
    }
    this.client = client;
    this.allocateOutput = allocateOutput;
    this.now = now;
    this.createId = createId;
    this.sleep = sleep;
    this.busyRetryDelayMs = busyRetryDelayMs;
    this.maxBusyRetries = maxBusyRetries;
    this.maxHistory = maxHistory;
    this.uploadSong = uploadSong;
    this.writeSidecars = writeSidecars;
    this.onUpdate = onUpdate;
    this.composeVideo = composeVideo;
    this.store = store;
    this.jobs = new Map();
    this.queue = [];
    this.activeJobId = null;
    this.drainPromise = null;
    this.pendingUploads = new Set();
    this.persistChain = Promise.resolve();
    if (store) this.#restore(store.load());
  }

  // A job that was queued or running when the process died cannot continue - its SongYUE2 request is
  // gone - so it comes back as a failed job with its finished songs intact and can be retried.
  #restore(entries) {
    let interrupted = false;
    for (const entry of entries) {
      if (!entry?.id || !entry.request) continue;
      const job = { ...entry, abortController: null, cancelRequested: false, uploadingPending: false };
      if (!TERMINAL_STATUSES.includes(job.status)) {
        job.status = "failed";
        job.completedAt = this.now().toISOString();
        job.error = { error: "서버가 재시작되어 작업이 중단되었습니다. 다시 시도해 주세요.", code: "JOB_INTERRUPTED" };
        interrupted = true;
      }
      this.jobs.set(job.id, job);
    }
    this.#pruneHistory();
    if (interrupted) this.#persist();
  }

  #persist() {
    if (!this.store) return;
    const snapshot = [...this.jobs.values()].map(serializeJob);
    this.persistChain = this.persistChain
      .then(() => this.store.save(snapshot))
      .catch((error) => console.error("[job-manager] 작업 목록 저장 실패:", error));
  }

  enqueue(input) {
    const request = normalizeGenerationRequest(input);
    const id = this.createId();
    const job = {
      id,
      request,
      meta: input && typeof input.meta === "object" && input.meta !== null ? input.meta : {},
      status: "queued",
      createdAt: this.now().toISOString(),
      startedAt: null,
      completedAt: null,
      progress: { completed: 0, total: request.count, current: 0 },
      results: [],
      error: null,
      abortController: null,
      cancelRequested: false,
    };
    this.jobs.set(id, job);
    this.queue.push(id);
    this.#emit(job);
    queueMicrotask(() => this.#drain());
    return cloneJob(job);
  }

  get(id) {
    const job = this.jobs.get(id);
    return job ? cloneJob(job) : null;
  }

  list() {
    return [...this.jobs.values()]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(cloneJob);
  }

  cancel(id) {
    const job = this.jobs.get(id);
    if (!job) return null;
    if (["completed", "failed", "cancelled"].includes(job.status)) return cloneJob(job);
    job.cancelRequested = true;
    job.abortController?.abort();
    if (job.status === "queued") {
      job.status = "cancelled";
      job.completedAt = this.now().toISOString();
      this.queue = this.queue.filter((queuedId) => queuedId !== id);
      this.#emit(job);
    }
    return cloneJob(job);
  }

  /**
   * Re-enqueues a finished job's original request as a brand new job, rather than reviving the old
   * one - the old job already has a completedAt and a place in history, and resetting it in place
   * would race the drain loop if it were still mid-cleanup.
   */
  retry(id) {
    const job = this.jobs.get(id);
    if (!job || !["completed", "failed", "cancelled"].includes(job.status)) return null;
    return this.enqueue({ ...job.request, meta: job.meta });
  }

  /**
   * Uploads every song of a finished job that is not on YouTube yet - a failed upload never discards
   * the file, so this is how it gets published later. Runs in the background; the job shows as
   * uploading until it is done.
   */
  uploadPending(id) {
    const job = this.jobs.get(id);
    if (!job || !this.uploadSong) return null;
    if (!TERMINAL_STATUSES.includes(job.status) || job.uploadingPending) return null;
    const pending = job.results.filter((result) => !result.upload?.videoId);
    if (!pending.length) return null;

    job.uploadingPending = true;
    this.#emit(job);
    const task = (async () => {
      try {
        for (const result of pending) {
          try {
            result.upload = (await this.uploadSong(result, job, result.sequence - 1, { manual: true })) ?? null;
          } catch (error) {
            result.upload = { accountId: null, accountLabel: null, videoId: null, url: null, error: toPublicError(error).error };
          }
          this.#emit(job);
        }
      } finally {
        job.uploadingPending = false;
        this.#emit(job);
      }
    })();
    this.pendingUploads.add(task);
    task.finally(() => this.pendingUploads.delete(task));
    return cloneJob(job);
  }

  /** Drops a finished job from the list. The song files themselves stay in the library. */
  remove(id) {
    const job = this.jobs.get(id);
    if (!job) return null;
    if (!TERMINAL_STATUSES.includes(job.status) || job.uploadingPending) return false;
    this.jobs.delete(id);
    this.#persist();
    return true;
  }

  async waitForIdle() {
    while (this.drainPromise || this.queue.length > 0 || this.pendingUploads.size > 0) {
      if (this.drainPromise) await this.drainPromise;
      else if (this.pendingUploads.size > 0) await Promise.all([...this.pendingUploads]);
      else await Promise.resolve();
    }
    await this.persistChain;
  }

  #drain() {
    if (this.drainPromise) return this.drainPromise;
    this.drainPromise = (async () => {
      while (this.queue.length > 0) {
        const id = this.queue.shift();
        const job = this.jobs.get(id);
        if (!job || job.status !== "queued") continue;
        this.activeJobId = id;
        await this.#run(job);
        this.activeJobId = null;
      }
    })().finally(() => {
      this.drainPromise = null;
      this.#pruneHistory();
      if (this.queue.length > 0) queueMicrotask(() => this.#drain());
    });
    return this.drainPromise;
  }

  async #run(job) {
    job.status = "running";
    job.startedAt = this.now().toISOString();
    this.#emit(job);

    try {
      for (let index = 0; index < job.request.count; index += 1) {
        if (job.cancelRequested) throw this.#cancelledError();
        job.progress.current = index + 1;
        this.#emit(job);
        // With a video composer the song is rendered as audio and dressed with its own picture here,
        // instead of taking the one-size-fits-all cover SongYUE2 puts on every mp4.
        const wantsVideo = Boolean(this.composeVideo) && job.request.outputFormat === "mp4";
        const renderRequest = wantsVideo ? { ...job.request, outputFormat: "wav" } : job.request;
        const output = await this.allocateOutput({
          outputRoot: job.request.outputRoot,
          outputFormat: renderRequest.outputFormat,
          date: this.now(),
        });
        const payload = buildSongYuePayload(renderRequest, output);
        job.abortController = new AbortController();
        const response = await this.#generateWithBusyRetry(payload, job);
        job.abortController = null;
        const result = {
          sequence: index + 1,
          requestedPath: output.path,
          path: response.output.path,
          fileName: response.output.fileName,
          format: response.output.format,
          stem: output.stem,
          folder: output.folder,
          warnings: Array.isArray(response.warnings) ? response.warnings : [],
          applied: response.applied ?? {},
          upload: null,
        };
        if (wantsVideo) {
          const videoPath = path.join(output.folder, `${output.stem}.mp4`);
          try {
            const video = await this.composeVideo({ audioPath: result.path, outputPath: videoPath, job, sequence: index + 1 });
            result.path = videoPath;
            result.fileName = `${output.stem}.mp4`;
            result.format = "mp4";
            result.coverSource = video?.source ?? null;
          } catch (error) {
            // The song itself is done, so a failed picture leaves the audio file and says why.
            result.warnings = [...result.warnings, `영상 만들기 실패: ${error.message}`];
            console.error(`[job-manager] 영상 합성 실패 (${output.stem}):`, error);
          }
        }
        job.results.push(result);
        job.progress.completed = index + 1;
        this.#emit(job);

        // The lyric and style are written next to the song as plain text so the library can show
        // them and they survive a restart - a sidecar failure is a warning, not a failed render.
        if (this.writeSidecars) {
          try {
            result.sidecars = await this.writeSidecars({
              folder: output.folder,
              stem: output.stem,
              lyric: job.request.lyric,
              style: job.request.style,
              title: job.request.title,
            });
          } catch (error) {
            result.sidecarError = toPublicError(error).error;
            console.error(`[job-manager] sidecar 저장 실패 (${output.stem}):`, error);
          }
        }

        // A failed upload must never discard an already generated file, so it is recorded on the
        // song instead of aborting the batch - the user can retry it from the library later.
        if (this.uploadSong) {
          job.status = "uploading";
          this.#emit(job);
          try {
            result.upload = (await this.uploadSong(result, job, index)) ?? null;
          } catch (error) {
            result.upload = { accountId: null, accountLabel: null, videoId: null, url: null, error: toPublicError(error).error };
          }
          job.status = "running";
          this.#emit(job);
        }
      }
      job.status = "completed";
    } catch (error) {
      if (job.cancelRequested || error?.code === "GENERATION_CANCELLED") {
        job.status = "cancelled";
      } else {
        job.status = "failed";
        job.error = toPublicError(error);
      }
    } finally {
      job.abortController = null;
      job.completedAt = this.now().toISOString();
      this.#emit(job);
    }
  }

  async #generateWithBusyRetry(payload, job) {
    for (let attempt = 0; ; attempt += 1) {
      if (job.cancelRequested) throw this.#cancelledError();
      try {
        return await this.client.generate(payload, { signal: job.abortController.signal });
      } catch (error) {
        if (error?.code !== "SONGYUE_BUSY" || attempt >= this.maxBusyRetries) throw error;
        await this.sleep(this.busyRetryDelayMs);
      }
    }
  }

  #cancelledError() {
    return new SongYueError("음악 생성이 취소되었습니다.", {
      code: "GENERATION_CANCELLED",
      status: 409,
    });
  }

  #emit(job) {
    this.onUpdate?.(cloneJob(job));
    this.#persist();
  }

  #pruneHistory() {
    const completed = [...this.jobs.values()]
      .filter((job) => ["completed", "failed", "cancelled"].includes(job.status))
      .sort((a, b) => b.completedAt.localeCompare(a.completedAt));
    for (const job of completed.slice(this.maxHistory)) this.jobs.delete(job.id);
  }
}
