import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildComfyPrompt,
  COVER_SOURCE_LABELS,
  fetchPhoto,
  findCoverImage,
  generateComfyImage,
  hashText,
  imageExtension,
  makeGraphicImage,
  planCover,
  startComfyUi,
} from "./cover-art.mjs";
import { pickArtStyle } from "./art-style.mjs";
import { composeVideo } from "./video-compose.mjs";

const DEFAULT_COMFY_URL = "http://127.0.0.1:8190";
// SongYUE2 keeps its ComfyUI next to this project; COMFYUI_ENGINE_PATH overrides it.
const DEFAULT_COMFY_ENGINE = fileURLToPath(new URL("../../../SongYUE2/engine/ComfyUI", import.meta.url));

/**
 * The picture for a song, planned from what the song is about and looked up in the order the user
 * chose: ComfyUI (Krea2 first), then a free web photo, then a generated graphic. `plan` can be passed in so the
 * songs of one job (which share a lyric) are planned once but still get a picture each.
 */
export async function makeSongCover({ title, lyrics, style, instrumental, seed, artStyle, plan, llm, env = process.env, ffmpeg = "ffmpeg", fetchImpl = globalThis.fetch }) {
  const usedPlan = plan ?? (await planCover({ title, lyrics, style, instrumental }, llm));
  const order = String(env.COVER_SOURCES ?? "comfy,web,graphic")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => COVER_SOURCE_LABELS[name]);
  const found = await findCoverImage({
    order: order.length ? order : undefined,
    sources: {
      web: () => fetchPhoto({ apiKey: env.PIXABAY_API_KEY, queries: usedPlan.queries, seed, fetchImpl }),
      comfy: () =>
        generateComfyImage({
          endpoint: env.COMFYUI_URL || DEFAULT_COMFY_URL,
          prompt: buildComfyPrompt(usedPlan.scene || "A quiet, atmospheric landscape at dusk", style, artStyle || pickArtStyle(seed)),
          seed,
          model: env.COVER_COMFY_MODEL || "auto",
          fetchImpl,
          ensureRunning: () => startComfyUi({ endpoint: env.COMFYUI_URL || DEFAULT_COMFY_URL, enginePath: env.COMFYUI_ENGINE_PATH || DEFAULT_COMFY_ENGINE, fetchImpl }),
        }),
      graphic: () => makeGraphicImage({ title, seedText: `${title}|${style}|${seed}`, ffmpeg }),
    },
  });
  return { ...found, plan: usedPlan };
}

/**
 * Cover picture + finished audio -> the mp4 that gets uploaded. A picture that was already made
 * (the songs of one set share it) can be passed in as `cover`; otherwise one is made here.
 */
export async function buildSongVideo({ audioPath, outputPath, title, lyrics, style, instrumental, seed, plan, cover: ready, llm, env, ffmpeg = "ffmpeg", fetchImpl }) {
  const cover = ready ?? (await makeSongCover({ title, lyrics, style, instrumental, seed, plan, llm, env, ffmpeg, fetchImpl }));
  if (!cover.buffer) throw new Error(`표지 이미지를 만들지 못했습니다. ${cover.notes.join(" / ")}`);
  const dir = await mkdtemp(path.join(os.tmpdir(), "music-automation-cover-"));
  try {
    const imagePath = path.join(dir, `cover${imageExtension(cover.buffer)}`);
    await writeFile(imagePath, cover.buffer);
    await composeVideo({ imagePath, audioPath, outputPath, ffmpeg });
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  return { source: cover.source, notes: cover.notes, plan: cover.plan };
}

/** A stable number per song so a job's songs each get a different picture, run after run. */
export function coverSeed(jobId, sequence) {
  return (hashText(String(jobId)) + Number(sequence || 0) * 7919) % 2147483647;
}

/** The audio track of an mp4, copied out untouched, so the picture can be swapped without re-encoding the sound. */
export function extractAudio({ videoPath, audioPath, ffmpeg = "ffmpeg", spawnImpl = spawn }) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(ffmpeg, ["-v", "error", "-y", "-i", videoPath, "-vn", "-c:a", "copy", audioPath], { windowsHide: true });
    child.once("error", reject);
    child.once("close", (code) => (code === 0 ? resolve(audioPath) : reject(new Error(`ffmpeg 오디오 추출 실패 (${code})`))));
  });
}

const MAX_KEPT_SET_COVERS = 60;

/**
 * The function the job manager calls to turn a finished song into its video. The songs of one set
 * (the Korean, English, Japanese and instrumental songs of a batch) share one picture per take: the
 * k-th song of every track wears the same picture, made once by whichever song comes first and reused
 * by the others. The scene is planned from the set's English lyric and style - not from a Korean or
 * Japanese lyric, or an instrumental's empty one - so every track gets the same scene. Only the last
 * few dozen pictures are kept in memory.
 */
export function createVideoComposer({ getLlm, getComfyModel, env, ffmpeg = "ffmpeg", makeCover = makeSongCover, buildVideo = buildSongVideo, remove = rm }) {
  const setCovers = new Map();
  const setPlans = new Map();
  const jobPlans = new WeakMap();

  return async function composeSongVideo({ audioPath, outputPath, job, sequence }) {
    const llm = await getLlm();
    // The model chosen in the settings is read for every song, so a change applies to the next picture without a restart.
    const comfyModel = await getComfyModel?.();
    const coverEnv = comfyModel && comfyModel !== "auto" ? { ...env, COVER_COMFY_MODEL: comfyModel } : env;
    const set = job.meta?.cover;
    const setLyrics = String(set?.lyrics ?? "");
    const input = set?.group
      ? {
          title: set.title || job.request.title || "",
          lyrics: setLyrics,
          style: set.style || job.request.style,
          instrumental: !setLyrics.replace(/\[[^\]]*\]/g, "").trim(),
          // The album look drawn from the instruction list for this song, when there was one.
          artStyle: set.artStyle,
        }
      : {
          title: job.request.title || "",
          lyrics: job.request.mode === "instrumental" ? "" : job.request.lyric,
          style: job.request.style,
          instrumental: job.request.mode === "instrumental",
        };
    const key = set?.group ? `${set.group}:${sequence}` : null;

    let cover = key && setCovers.has(key) ? await setCovers.get(key).catch(() => null) : null;
    if (!cover?.buffer) {
      const pending = makeCover({
        ...input,
        seed: coverSeed(set?.group ?? job.id, sequence),
        plan: set?.group ? setPlans.get(set.group) : jobPlans.get(job),
        llm,
        env: coverEnv,
        ffmpeg,
      });
      if (key) {
        setCovers.set(key, pending);
        while (setCovers.size > MAX_KEPT_SET_COVERS) setCovers.delete(setCovers.keys().next().value);
      }
      try {
        cover = await pending;
      } catch (error) {
        // A failed picture must not stick: the next song of the set tries again.
        if (key) setCovers.delete(key);
        throw error;
      }
      if (!cover.buffer && key) setCovers.delete(key);
      if (set?.group) setPlans.set(set.group, cover.plan);
      else jobPlans.set(job, cover.plan);
    }

    const built = await buildVideo({ audioPath, outputPath, cover, ffmpeg });
    await remove(audioPath, { force: true });
    return { source: built.source };
  };
}
