import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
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
} from "./cover-art.mjs";
import { composeVideo } from "./video-compose.mjs";

const DEFAULT_COMFY_URL = "http://127.0.0.1:8190";

/**
 * The picture for a song, planned from what the song is about and looked up in the order the user
 * chose: ComfyUI (Krea2 first), then a free web photo, then a generated graphic. `plan` can be passed in so the
 * songs of one job (which share a lyric) are planned once but still get a picture each.
 */
export async function makeSongCover({ title, lyrics, style, instrumental, seed, plan, llm, env = process.env, ffmpeg = "ffmpeg", fetchImpl = globalThis.fetch }) {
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
          prompt: buildComfyPrompt(usedPlan.scene || "A quiet, atmospheric landscape at dusk", style),
          seed,
          model: env.COVER_COMFY_MODEL || "auto",
          fetchImpl,
        }),
      graphic: () => makeGraphicImage({ title, seedText: `${title}|${style}|${seed}`, ffmpeg }),
    },
  });
  return { ...found, plan: usedPlan };
}

/** Cover picture + finished audio -> the mp4 that gets uploaded. */
export async function buildSongVideo({ audioPath, outputPath, title, lyrics, style, instrumental, seed, plan, llm, env, ffmpeg = "ffmpeg", fetchImpl }) {
  const cover = await makeSongCover({ title, lyrics, style, instrumental, seed, plan, llm, env, ffmpeg, fetchImpl });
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
