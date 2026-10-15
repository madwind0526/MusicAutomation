import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const COVER_WIDTH = 1280;
export const COVER_HEIGHT = 720;
// Free stock photos only (Pixabay license): a picture pulled from an arbitrary web page would put a
// copyright claim on every video uploaded to the channel.
const PIXABAY_URL = "https://pixabay.com/api/";
const FONT_CANDIDATES = ["C:/Windows/Fonts/malgun.ttf", "C:/Windows/Fonts/malgunbd.ttf", "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc"];
const FALLBACK_QUERIES = ["quiet street night", "rainy window", "sunset sky", "misty mountain", "empty road", "city lights night", "calm sea", "autumn forest"];

export function hashText(text) {
  let hash = 2166136261;
  for (const char of String(text)) {
    hash ^= char.codePointAt(0);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

const oneLine = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const asciiOnly = (value) => oneLine(String(value ?? "").replace(/[^ -~]/g, " "), 200);

// ---------- what the picture should show ----------

const PLAN_SYSTEM_PROMPT = `You choose picture ideas for a song's album cover.
Answer with one JSON object only, no commentary and no code fence.

Rules:
- "queries": 3 stock photo search queries in English, each 2 to 4 words, about concrete things a camera can photograph (place, weather, light, an object) that fit the imagery of the song.
- "scene": one English sentence describing a picture of the same imagery. Leave out signs, shop fronts with writing, posters, billboards, screens, books and any other object whose point is its writing, so the picture has no lettering. Choose nature, light, weather, rooms and silhouettes instead.
- Never use the singer, the language of the song or the music genre as the subject. Different songs must get different pictures.
- Write "queries" and "scene" in English only, never in Korean or Japanese.`;

// Subjects that make an image model write on things: it draws a shop front or a sign and fills it with
// Hangul-like or Japanese-like glyphs whatever the prompt says about languages. They are swapped for a
// neutral lit building or dropped, so the picture has nothing to write on.
const TEXT_PRONE_PLACES = /\b(?:convenience stores?|corner stores?|storefronts?|shop ?fronts?|shops?|stores?|supermarkets?|cafes?|coffee shops?|restaurants?|diners?|bars?|pubs?|kiosks?|markets?)\b/gi;
const WRITTEN_THING =
  "(?:(?:neon|shop|street|road|traffic|menu|bus|name)\\s+)?(?:signs?|signboards?|signposts?|billboards?|posters?|banners?|menus?|marquees?|placards?|labels?|screens?|newspapers?|books?|letters?|notes?|timetables?|schedules?|boards?)";
// The whole phrase goes - its connector, article and up to two adjectives - so no dangling "and a" is left.
const WRITTEN_PHRASE = new RegExp(`(?:\\b(?:with|and|plus|including|beside|near)\\s+)?(?:\\b(?:an?|the|some)\\s+)?(?:\\b[A-Za-z-]+\\s+){0,2}?\\b${WRITTEN_THING}\\b`, "gi");

export function stripTextProneSubjects(scene) {
  return String(scene ?? "")
    .replace(WRITTEN_PHRASE, "")
    .replace(TEXT_PRONE_PLACES, "softly lit building")
    .replace(/\s+([,.])/g, "$1")
    .replace(/([,.])\s*(?:[,.]\s*)+/g, "$1 ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/**
 * The title and lyrics say what the song is about, so the picture is planned from them. The model
 * answers in English because stock photo search and the image model do not understand Korean, and a
 * Korean line in an image prompt gets drawn into the picture as letters.
 */
export async function planCover({ title, lyrics, style, instrumental }, client) {
  const fallback = { queries: [], scene: "" };
  if (!client) return fallback;
  try {
    const raw = await client.complete(
      PLAN_SYSTEM_PROMPT,
      `Song title: ${oneLine(title, 80) || "untitled"}
Music style: ${asciiOnly(style)}
${instrumental ? "This is an instrumental piece." : `Lyrics:\n${oneLine(String(lyrics ?? "").replace(/\[[^\]]*\]/g, " "), 900)}`}
JSON shape: {"queries":["query one","query two","query three"],"scene":"one sentence"}`,
    );
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    const parsed = JSON.parse(raw.slice(start, end + 1));
    const queries = (Array.isArray(parsed.queries) ? parsed.queries : [])
      .map((query) => asciiOnly(query))
      .filter((query) => query.length >= 3)
      .slice(0, 4);
    let scene = stripTextProneSubjects(asciiOnly(parsed.scene));
    // A scene that came back in another script or empty (asciiOnly leaves just punctuation) is rebuilt
    // from the search ideas, which are always English.
    if ((scene.match(/[A-Za-z]/g) ?? []).length < 12) scene = queries.length ? `${queries.slice(0, 2).join(", ")}.` : "";
    return { queries, scene };
  } catch {
    return fallback;
  }
}

// ---------- 1. free stock photo ----------

export function pickPhoto(hits, seed) {
  const usable = (hits ?? []).filter((hit) => hit.largeImageURL && hit.imageWidth >= COVER_WIDTH && hit.imageHeight >= COVER_HEIGHT);
  // Close to 16:9 first, so little is cropped away; the seed then spreads songs over the best twenty.
  usable.sort((a, b) => Math.abs(Math.log(a.imageWidth / a.imageHeight / (16 / 9))) - Math.abs(Math.log(b.imageWidth / b.imageHeight / (16 / 9))));
  const best = usable.slice(0, 20);
  return best.length ? best[Math.abs(Number(seed) || 0) % best.length] : null;
}

export async function fetchPhoto({ apiKey, queries, seed, fetchImpl = globalThis.fetch }) {
  if (!apiKey) return null;
  const list = [...(queries ?? []), FALLBACK_QUERIES[Math.abs(Number(seed) || 0) % FALLBACK_QUERIES.length]];
  for (const query of list) {
    const params = new URLSearchParams({
      key: apiKey,
      q: query,
      image_type: "photo",
      orientation: "horizontal",
      min_width: String(COVER_WIDTH),
      min_height: String(COVER_HEIGHT),
      safesearch: "true",
      order: "popular",
      per_page: "50",
    });
    const response = await fetchImpl(`${PIXABAY_URL}?${params}`);
    if (!response.ok) throw new Error(`Pixabay ${response.status}`);
    const hit = pickPhoto((await response.json()).hits, seed);
    if (!hit) continue;
    const picture = await fetchImpl(hit.largeImageURL);
    if (!picture.ok) throw new Error(`Pixabay image ${picture.status}`);
    return Buffer.from(await picture.arrayBuffer());
  }
  return null;
}

// ---------- 2. ComfyUI ----------

// Each profile is one image model: how to find its files among what ComfyUI has installed, and the
// workflow that runs it. The models were checked against ComfyUI's own template workflows. H3 (MiniMax)
// is a video model - a still would have to be cut out of a generated clip - so it is not one of them.
const first = (names, patterns) => {
  for (const pattern of patterns) {
    const found = names.find((name) => pattern.test(name));
    if (found) return found;
  }
  return null;
};
const optionsOf = (info, node, field) => (info?.[node]?.input?.required?.[field]?.[0] ?? []).filter((item) => typeof item === "string");

const NEGATIVE_QWEN = "低分辨率，低画质，肢体畸形，手指畸形，画面过饱和，蜡像感，人脸无细节，过度光滑，画面具有AI感。构图混乱。文字模糊，扭曲";

function loaders(models, clipType) {
  return {
    1: { class_type: "UNETLoader", inputs: { unet_name: models.unet, weight_dtype: "default" } },
    2: { class_type: "CLIPLoader", inputs: { clip_name: models.clip, type: clipType, device: "default" } },
    3: { class_type: "VAELoader", inputs: { vae_name: models.vae } },
  };
}

export const COMFY_PROFILES = Object.freeze({
  // Krea 2 Turbo: 8 steps, follows a scene description closely.
  krea2: {
    label: "Krea 2 Turbo",
    pick: (info) => {
      const unet = first(optionsOf(info, "UNETLoader", "unet_name"), [/krea2_turbo_fp8_scaled/i, /krea2_turbo_fp8\.safetensors/i, /krea2_turbo_nvfp4/i]);
      const clip = first(optionsOf(info, "CLIPLoader", "clip_name"), [/qwen3vl_4b_fp8_scaled/i]);
      const vae = first(optionsOf(info, "VAELoader", "vae_name"), [/(^|[\\/])qwen_image_vae\.safetensors$/i]);
      return unet && clip && vae ? { unet, clip, vae } : null;
    },
    build: ({ models, prompt, seed, width, height }) => ({
      ...loaders(models, "krea2"),
      4: { class_type: "CLIPTextEncode", inputs: { text: prompt, clip: ["2", 0] } },
      5: { class_type: "ConditioningZeroOut", inputs: { conditioning: ["4", 0] } },
      6: { class_type: "EmptyLatentImage", inputs: { width, height, batch_size: 1 } },
      7: { class_type: "KSampler", inputs: { model: ["1", 0], seed, steps: 8, cfg: 1.0, sampler_name: "euler", scheduler: "simple", positive: ["4", 0], negative: ["5", 0], latent_image: ["6", 0], denoise: 1.0 } },
      8: { class_type: "VAEDecode", inputs: { samples: ["7", 0], vae: ["3", 0] } },
      9: { class_type: "PreviewImage", inputs: { images: ["8", 0] } },
    }),
  },
  // FLUX.2 klein 4B (distilled): 4 steps.
  flux2: {
    label: "FLUX.2 klein",
    pick: (info) => {
      const unet = first(optionsOf(info, "UNETLoader", "unet_name"), [/flux-2-klein-4b\.safetensors$/i]);
      const clip = first(optionsOf(info, "CLIPLoader", "clip_name"), [/(^|[\\/])qwen_3_4b\.safetensors$/i]);
      const vae = first(optionsOf(info, "VAELoader", "vae_name"), [/flux2[\\/]flux2-vae\.safetensors$/i]);
      return unet && clip && vae ? { unet, clip, vae } : null;
    },
    build: ({ models, prompt, seed, width, height }) => ({
      ...loaders(models, "flux2"),
      4: { class_type: "CLIPTextEncode", inputs: { text: prompt, clip: ["2", 0] } },
      5: { class_type: "ConditioningZeroOut", inputs: { conditioning: ["4", 0] } },
      6: { class_type: "KSamplerSelect", inputs: { sampler_name: "euler" } },
      7: { class_type: "Flux2Scheduler", inputs: { steps: 4, width, height } },
      8: { class_type: "CFGGuider", inputs: { model: ["1", 0], positive: ["4", 0], negative: ["5", 0], cfg: 1 } },
      9: { class_type: "EmptyFlux2LatentImage", inputs: { width, height, batch_size: 1 } },
      10: { class_type: "RandomNoise", inputs: { noise_seed: seed } },
      11: { class_type: "SamplerCustomAdvanced", inputs: { noise: ["10", 0], guider: ["8", 0], sampler: ["6", 0], sigmas: ["7", 0], latent_image: ["9", 0] } },
      12: { class_type: "VAEDecode", inputs: { samples: ["11", 0], vae: ["3", 0] } },
      13: { class_type: "PreviewImage", inputs: { images: ["12", 0] } },
    }),
  },
  // Qwen-Image 2512: the most faithful to a long description, and the slowest.
  qwen: {
    label: "Qwen-Image 2512",
    pick: (info) => {
      const unet = first(optionsOf(info, "UNETLoader", "unet_name"), [/qwen_image_2512-nvfp4/i, /qwen_image_2512_fp8/i]);
      const clip = first(optionsOf(info, "CLIPLoader", "clip_name"), [/qwen_2\.5_vl_7b_fp8_scaled/i]);
      const vae = first(optionsOf(info, "VAELoader", "vae_name"), [/qwen[\\/]qwen_image_vae\.safetensors$/i, /(^|[\\/])qwen_image_vae\.safetensors$/i]);
      return unet && clip && vae ? { unet, clip, vae } : null;
    },
    build: ({ models, prompt, seed, width, height }) => ({
      ...loaders(models, "qwen_image"),
      4: { class_type: "CLIPTextEncode", inputs: { text: prompt, clip: ["2", 0] } },
      5: { class_type: "CLIPTextEncode", inputs: { text: NEGATIVE_QWEN, clip: ["2", 0] } },
      6: { class_type: "ModelSamplingAuraFlow", inputs: { model: ["1", 0], shift: 3.1 } },
      7: { class_type: "EmptySD3LatentImage", inputs: { width, height, batch_size: 1 } },
      8: { class_type: "KSampler", inputs: { model: ["6", 0], seed, steps: 30, cfg: 4, sampler_name: "euler", scheduler: "simple", positive: ["4", 0], negative: ["5", 0], latent_image: ["7", 0], denoise: 1.0 } },
      9: { class_type: "VAEDecode", inputs: { samples: ["8", 0], vae: ["3", 0] } },
      10: { class_type: "PreviewImage", inputs: { images: ["9", 0] } },
    }),
  },
  // Qwen-Image 2.1: its own text encoder (Qwen3-VL 8B), its own 4-channel VAE and a dedicated text-encode node that
  // ComfyUI only has in newer versions, so a ComfyUI without that node cannot run it. Steps, cfg and sampler are the
  // ones of ComfyUI's template (25 steps, cfg 1, euler); the turbo checkpoint is a fallback and needs far fewer steps.
  qwen21: {
    label: "Qwen Image 2.1",
    requiresNode: "TextEncodeQwenImage21",
    pick: (info) => {
      if (!info?.TextEncodeQwenImage21) return null;
      const units = optionsOf(info, "UNETLoader", "unet_name");
      const turbo = !first(units, [/qwen_image_2\.1_int8_convrot/i, /qwen_image_2\.1_bf16/i]);
      const unet = first(units, [/qwen_image_2\.1_int8_convrot/i, /qwen_image_2\.1_bf16/i, /qwen_image_2\.1_turbo_int8_convrot/i, /qwen_image_2\.1_turbo_bf16/i]);
      const clip = first(optionsOf(info, "CLIPLoader", "clip_name"), [/qwen3vl_8b_int8_convrot/i, /qwen3vl_8b_fp8_scaled/i, /qwen3vl_8b_bf16/i]);
      const vae = first(optionsOf(info, "VAELoader", "vae_name"), [/qwen_image_2\.1_vae_bf16/i]);
      return unet && clip && vae ? { unet, clip, vae, turbo } : null;
    },
    build: ({ models, prompt, seed, width, height }) => ({
      ...loaders(models, "qwen_image"),
      4: { class_type: "TextEncodeQwenImage21", inputs: { clip: ["2", 0], vae: ["3", 0], prompt, negative_prompt: "", resolution: 1024 } },
      5: { class_type: "EmptyLatentImage", inputs: { width, height, batch_size: 1 } },
      6: { class_type: "KSampler", inputs: { model: ["1", 0], seed, steps: models.turbo ? 8 : 25, cfg: 1, sampler_name: "euler", scheduler: "simple", positive: ["4", 0], negative: ["4", 1], latent_image: ["5", 0], denoise: 1.0 } },
      7: { class_type: "VAEDecode", inputs: { samples: ["6", 0], vae: ["3", 0] } },
      8: { class_type: "PreviewImage", inputs: { images: ["7", 0] } },
    }),
  },
  // Z-Image Turbo: the older model SongYUE2 uses for its own covers.
  zimage: {
    label: "Z-Image Turbo",
    pick: (info) => {
      const unet = first(optionsOf(info, "UNETLoader", "unet_name"), [/z[_-]?image[_-]?turbo.*nvfp4/i, /z[_-]?image[_-]?turbo.*fp8/i, /z[_-]?image[_-]?turbo.*bf16/i]);
      const clip = first(optionsOf(info, "CLIPLoader", "clip_name"), [/qwen_3_4b_fp8_mixed/i, /qwen_3_4b_fp4_mixed/i, /qwen_3_4b\.safetensors$/i]);
      const vae = first(optionsOf(info, "VAELoader", "vae_name"), [/(^|[\\/])ae\.safetensors$/i]);
      return unet && clip && vae ? { unet, clip, vae } : null;
    },
    build: ({ models, prompt, seed, width, height }) => ({
      ...loaders(models, "lumina2"),
      4: { class_type: "CLIPTextEncode", inputs: { text: prompt, clip: ["2", 0] } },
      5: { class_type: "ConditioningZeroOut", inputs: { conditioning: ["4", 0] } },
      6: { class_type: "ModelSamplingAuraFlow", inputs: { model: ["1", 0], shift: 3.0 } },
      7: { class_type: "EmptySD3LatentImage", inputs: { width, height, batch_size: 1 } },
      8: { class_type: "KSampler", inputs: { model: ["6", 0], seed, steps: 8, cfg: 1.0, sampler_name: "res_multistep", scheduler: "simple", positive: ["4", 0], negative: ["5", 0], latent_image: ["7", 0], denoise: 1.0 } },
      9: { class_type: "VAEDecode", inputs: { samples: ["8", 0], vae: ["3", 0] } },
      10: { class_type: "PreviewImage", inputs: { images: ["9", 0] } },
    }),
  },
});

// Newest and fastest first; the first one whose files are installed is used.
export const COMFY_AUTO_ORDER = Object.freeze(["krea2", "flux2", "qwen", "zimage"]);

/** The models the settings page offers for the album picture. */
export const COVER_MODEL_CHOICES = Object.freeze(["zimage", "krea2", "qwen21"]);
export const DEFAULT_COVER_MODEL = "krea2";

/** A saved choice that is not one of the offered models (including the older "auto") is Krea2. */
export function normalizeCoverModel(value) {
  return COVER_MODEL_CHOICES.includes(value) ? value : DEFAULT_COVER_MODEL;
}

// What the profiles need to find among ComfyUI's loaders; the Qwen 2.1 profile also needs its own node.
const INFO_NODES = ["UNETLoader", "CLIPLoader", "VAELoader", "TextEncodeQwenImage21"];

async function readComfyInfo({ endpoint, fetchImpl }) {
  const entries = await Promise.all(INFO_NODES.map((node) => fetchImpl(`${endpoint}/object_info/${node}`).then((response) => (response.ok ? response.json() : {}), () => ({}))));
  return Object.assign({}, ...entries);
}

/**
 * Which of the offered models can run on this ComfyUI right now, with the reason when one cannot, so the settings page
 * can say so instead of the pictures quietly coming out of another model.
 */
export async function listComfyModels({ endpoint, fetchImpl = globalThis.fetch }) {
  const alive = await fetchImpl(`${endpoint}/system_stats`, { signal: AbortSignal.timeout(2500) }).then((response) => response.ok, () => false);
  const models = [];
  const info = alive ? await readComfyInfo({ endpoint, fetchImpl }) : {};
  for (const name of COVER_MODEL_CHOICES) {
    const profile = COMFY_PROFILES[name];
    let reason = "";
    if (!alive) reason = "ComfyUI가 꺼져 있습니다.";
    else if (!profile.pick(info)) {
      reason = profile.requiresNode && !info[profile.requiresNode]
        ? `설치된 ComfyUI에 ${profile.label}용 노드(${profile.requiresNode})가 없습니다. ComfyUI를 업데이트해 주세요.`
        : `${profile.label} 모델 파일이 ComfyUI에 없습니다.`;
    }
    models.push({ id: name, label: profile.label, available: !reason, reason });
  }
  return { comfyRunning: alive, models };
}

let comfyStarting = null;

/**
 * Starts the ComfyUI that SongYUE2 keeps under its engine folder (same command line SongYUE2 uses, with Comfy Kitchen
 * attention) and waits until it answers. Resolves true when it is running, false when it cannot be started here
 * (a remote address, no engine folder). Callers at the same time share one start.
 */
export function startComfyUi({ endpoint, enginePath, fetchImpl = globalThis.fetch, spawnImpl = spawn, fileExists = existsSync, waitMs = 90000, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  comfyStarting ??= (async () => {
    let url;
    try { url = new URL(endpoint); } catch { return false; }
    if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname)) return false;
    const python = path.join(enginePath, ".venv", "Scripts", "python.exe");
    if (!fileExists(python)) return false;
    const child = spawnImpl(python, ["main.py", "--listen", url.hostname, "--port", url.port || "8188", "--disable-auto-launch", "--use-ck-attention"], { cwd: enginePath, windowsHide: true, detached: true, stdio: "ignore" });
    child.on?.("error", () => {});
    child.unref?.();
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      if (await fetchImpl(`${endpoint}/system_stats`, { signal: AbortSignal.timeout(1500) }).then((response) => response.ok, () => false)) return true;
      await sleep(1500);
    }
    return false;
  })().finally(() => { comfyStarting = null; });
  return comfyStarting;
}

export function buildComfyPrompt(scene, style, artStyle) {
  const styleWords = asciiOnly(style).replace(/\b(?:male|female)\b|\bvocals?\b|\bsingers?\b|\bduet\b/gi, " ").replace(/\s{2,}/g, " ").trim().slice(0, 160);
  return [
    // Whatever language the song is in, the picture must not carry Hangul or Japanese: the image models
    // draw them as garbled shapes. Krea2 runs without a negative prompt (cfg 1), and telling it to write
    // "English only" was not obeyed - signs still came out as Hangul-like glyphs - so the scene is kept
    // free of lettering first, and English is only the fallback for text that cannot be avoided.
    // The look of the picture is the art style drawn for this song, so one channel's covers do not all share one look.
    `Album cover artwork, ${String(artStyle ?? "").trim() || "cinematic painterly illustration"}, rich atmosphere, balanced wide composition, with no title, caption or watermark text laid over the picture.`,
    "The scene shows no visible lettering at all: no signs with writing, posters, labels, banners, screens or documents. If some text is unavoidable it must read in English only, using Latin letters, never Korean Hangul, Japanese or any other non-English characters.",
    scene ? `Scene: ${scene}` : "",
    styleWords ? `Mood of the music: ${styleWords}.` : "",
  ].filter(Boolean).join(" ");
}

/**
 * Makes one picture with the chosen ComfyUI model (`model` is a profile name or "auto") and returns
 * the image bytes, or null when ComfyUI is not running or the model files are not installed.
 */
export async function generateComfyImage({ endpoint, prompt, seed, model = "auto", width = 1280, height = 1280, timeoutMs = 300000, fetchImpl = globalThis.fetch, ensureRunning, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  const json = async (url, init) => {
    const response = await fetchImpl(url, init);
    if (!response.ok) throw new Error(`ComfyUI ${response.status}`);
    return response.json();
  };
  const isAlive = () => fetchImpl(`${endpoint}/system_stats`, { signal: AbortSignal.timeout(2500) }).then((response) => response.ok, () => false);
  // A ComfyUI that is not running is started here when the caller knows how, so the picture does not depend on
  // something else having started it earlier.
  const alive = (await isAlive()) || (ensureRunning ? await ensureRunning().catch(() => false) : false);
  if (!alive) return null;

  const info = await readComfyInfo({ endpoint, fetchImpl });
  // A chosen model that this ComfyUI cannot run falls back to the usual order, so the album still gets a picture.
  const candidates = model === "auto" || !COMFY_PROFILES[model] ? COMFY_AUTO_ORDER : [model, ...COMFY_AUTO_ORDER.filter((name) => name !== model)];
  let chosen = null;
  for (const name of candidates) {
    const profile = COMFY_PROFILES[name];
    const models = profile?.pick(info);
    if (models) {
      chosen = { profile, models };
      if (model !== "auto" && name !== model) console.warn(`[cover] ${COMFY_PROFILES[model]?.label ?? model} 을(를) 쓸 수 없어 ${profile.label} 으로 그립니다.`);
      break;
    }
  }
  if (!chosen) return null;

  const queued = await json(`${endpoint}/prompt`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: chosen.profile.build({ models: chosen.models, prompt, seed, width, height }) }),
  });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const entry = (await json(`${endpoint}/history/${queued.prompt_id}`))[queued.prompt_id];
    if (entry?.status?.status_str === "error") {
      const failure = (entry.status.messages ?? []).find((message) => message[0] === "execution_error");
      throw new Error(failure?.[1]?.exception_message ?? "ComfyUI reported an error");
    }
    if (entry?.status?.completed) {
      const image = Object.values(entry.outputs ?? {}).flatMap((node) => node.images ?? [])[0];
      if (!image) throw new Error("ComfyUI returned no picture");
      const query = new URLSearchParams({ filename: image.filename, subfolder: image.subfolder ?? "", type: image.type ?? "temp" });
      const picture = await fetchImpl(`${endpoint}/view?${query}`);
      if (!picture.ok) throw new Error(`ComfyUI view ${picture.status}`);
      return Buffer.from(await picture.arrayBuffer());
    }
    await sleep(1000);
  }
  throw new Error("cover generation timed out");
}

// ---------- 3. graphic ----------

function hslToHex(hue, saturation, lightness) {
  const a = saturation * Math.min(lightness, 1 - lightness);
  const channel = (n) => {
    const k = (n + hue / 30) % 12;
    return Math.round(255 * (lightness - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [channel(0), channel(8), channel(4)].map((value) => value.toString(16).padStart(2, "0")).join("");
}

export function graphicColors(seedText) {
  const hash = hashText(seedText);
  const hue = hash % 360;
  return { from: hslToHex(hue, 0.62, 0.38), to: hslToHex((hue + 42) % 360, 0.7, 0.16) };
}

// Wide (Hangul, CJK) characters count 1 and Latin ones about half, so a line holds about the same width.
export function wrapTitle(title, unitsPerLine = 14, maxLines = 3) {
  const units = (text) => [...text].reduce((sum, char) => sum + (/[ -~]/.test(char) ? 0.55 : 1), 0);
  const lines = [];
  let line = "";
  for (const char of String(title ?? "").replace(/\s+/g, " ").trim()) {
    if (units(line + char) > unitsPerLine && line.trim()) {
      const space = line.lastIndexOf(" ");
      if (char !== " " && space > 0) {
        lines.push(line.slice(0, space).trim());
        line = line.slice(space + 1);
      } else {
        lines.push(line.trim());
        line = "";
      }
      if (lines.length === maxLines) break;
    }
    line += char;
  }
  if (lines.length < maxLines && line.trim()) lines.push(line.trim());
  return lines.filter(Boolean);
}

const filterPath = (file) => file.replace(/\\/g, "/").replace(/:/g, "\\:");

export async function makeGraphicImage({ title, seedText, ffmpeg = "ffmpeg", spawnImpl = spawn, fontExists = (file) => readFile(file).then(() => true, () => false) }) {
  const { from, to } = graphicColors(seedText || title);
  const dir = await mkdtemp(path.join(os.tmpdir(), "music-automation-graphic-"));
  try {
    let font = null;
    for (const candidate of FONT_CANDIDATES) {
      if (await fontExists(candidate)) {
        font = candidate;
        break;
      }
    }
    const filters = ["vignette=angle=PI/4"];
    const lines = wrapTitle(title);
    if (font && lines.length) {
      const fontSize = lines.length > 2 ? 78 : 92;
      const gap = 24;
      const top = Math.round(COVER_HEIGHT / 2 - (lines.length * fontSize + (lines.length - 1) * gap) / 2);
      for (const [index, text] of lines.entries()) {
        const file = path.join(dir, `line${index}.txt`);
        await writeFile(file, text, "utf8");
        filters.push(`drawtext=fontfile='${filterPath(font)}':textfile='${filterPath(file)}':fontsize=${fontSize}:fontcolor=white:x=(w-text_w)/2:y=${top + index * (fontSize + gap)}:shadowcolor=black@0.45:shadowx=3:shadowy=3`);
      }
    }
    const output = path.join(dir, "cover.jpg");
    const args = ["-v", "error", "-y", "-f", "lavfi", "-i", `gradients=s=${COVER_WIDTH}x${COVER_HEIGHT}:c0=0x${from}:c1=0x${to}:x0=0:y0=0:x1=${COVER_WIDTH}:y1=${COVER_HEIGHT}:d=1:r=1`, "-vf", filters.join(","), "-frames:v", "1", "-q:v", "2", output];
    await new Promise((resolve, reject) => {
      const child = spawnImpl(ffmpeg, args, { windowsHide: true });
      child.once("error", reject);
      child.once("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited with code ${code}`))));
    });
    return await readFile(output);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// ---------- the chain ----------

export const COVER_SOURCE_LABELS = Object.freeze({ web: "웹 사진", comfy: "ComfyUI", graphic: "그래픽" });

/**
 * Tries the sources in order - ComfyUI, then a free web photo, then a generated graphic - and returns
 * the first picture. A source that is not set up, finds nothing or fails just hands over to the next
 * one, so a song never ends up without a cover.
 */
export async function findCoverImage({ sources, order = ["comfy", "web", "graphic"] }) {
  const notes = [];
  for (const name of order) {
    try {
      const buffer = await sources[name]?.();
      if (buffer?.length) return { buffer, source: name, notes };
      notes.push(`${COVER_SOURCE_LABELS[name]}: 사용할 수 있는 이미지가 없습니다.`);
    } catch (error) {
      notes.push(`${COVER_SOURCE_LABELS[name]}: ${error.message}`);
    }
  }
  return { buffer: null, source: null, notes };
}

export function imageExtension(buffer) {
  return buffer.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) ? ".png" : ".jpg";
}
