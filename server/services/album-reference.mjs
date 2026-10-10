import { mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { SongYueError } from "../songyue/errors.mjs";
import { readImagePrompt } from "./image-meta.mjs";

/**
 * The album look list from pictures. Every picture in the reference folder is looked at, written down as a short
 * English look (medium, palette, texture, composition), and those looks are merged into the requested number of
 * different style phrases. Nothing is random here: the phrases come from the pictures that are in the folder, and
 * a picture that was changed or added is looked at again the next time.
 */

const IMAGE_PATTERN = /\.(?:jpe?g|png|webp)$/i;
const BATCH_SIZE = 6;
const CONCURRENCY = 3;
// A rich look runs to several sentences of detail: medium, brushwork, palette, texture, light, composition, mood.
const MAX_STYLE_LENGTH = 800;
const MIN_STYLE_LENGTH = 40;
/** Marks a description that is the picture's own generation prompt, read from the file, not looked at. */
const PROMPT_PREFIX = "Generation prompt: ";
const MERGE_ROUNDS = 4;

function fail(message, code, status = 502) {
  return new SongYueError(message, { code, status });
}

/** The pictures of the folder, by name. A missing folder is the same as an empty one. */
export async function listReferenceImages(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || !IMAGE_PATTERN.test(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const info = await stat(full).catch(() => null);
    if (info) files.push({ name: entry.name, path: full, key: `${entry.name}|${info.size}|${Math.round(info.mtimeMs)}` });
  }
  return files.sort((a, b) => a.name.localeCompare(b.name));
}

async function readCache(cachePath) {
  try {
    const parsed = JSON.parse(await readFile(cachePath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

async function writeCache(cachePath, data) {
  await mkdir(path.dirname(cachePath), { recursive: true });
  const temporaryPath = `${cachePath}.${process.pid}.tmp`;
  await writeFile(temporaryPath, JSON.stringify(data, null, 2), "utf8");
  await rename(temporaryPath, cachePath);
}

function parseJson(text) {
  const raw = String(text ?? "").trim();
  const candidates = [raw];
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start >= 0 && end > start) candidates.push(raw.slice(start, end + 1));
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
      // try the next candidate
    }
  }
  return null;
}

const DESCRIBE_SYSTEM = `You are an art director who turns reference pictures into style phrases for an image generator.
Answer with one JSON object only, no commentary and no code fence: {"items":[{"file":"file name","style":"style phrase"}]}.

Rules:
- Open every listed picture with the Read tool and look at it.
- Write one English style description per picture, rich and detailed, 350 to 700 characters, one line, as comma separated phrases.
- Describe how the picture is made so that a completely different scene could be drawn in the same way. Cover all of these, concretely: the medium and technique (and how it is rendered: brushwork, line quality, edges, finish), the colour palette with specific colour names and which ones dominate, the surface and texture (paper grain, canvas weave, film grain, gloss, cracks, halftone), the light and shadow (direction, softness, contrast, glow), the composition (framing, camera distance and angle, scale of the subject against the space, negative space, symmetry, depth, layering) and the mood and atmosphere.
- Describe the look, not the story: do not name the particular people, animals, buildings or places in it, and never mention text, letters, logos, captions or artist names.
- Be concrete about colours and texture. Do not write vague words alone such as beautiful, artistic or stunning.`;

async function describeBatch(batch, client) {
  const user = [
    "Look at these picture files and write one style phrase for each:",
    ...batch.map((file) => `- ${file.name}: ${file.path}`),
    `JSON shape: {"items":[{"file":"${batch[0].name}","style":"medium, palette, texture, light, composition, mood"}]}`,
  ].join("\n");
  const parsed = parseJson(await client.completeWithImages(DESCRIBE_SYSTEM, user, { dirs: [...new Set(batch.map((file) => path.dirname(file.path)))] }));
  const byName = new Map();
  for (const item of Array.isArray(parsed?.items) ? parsed.items : []) {
    const name = path.basename(String(item?.file ?? ""));
    const style = String(item?.style ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_STYLE_LENGTH);
    if (name && style.length >= MIN_STYLE_LENGTH) byName.set(name, style);
  }
  return byName;
}

/** The look of every picture. Pictures that were already looked at (same name, size and date) come from the cache. */
export async function describeReferences({ files, client, cachePath }) {
  if (typeof client?.completeWithImages !== "function") {
    throw fail(
      "그림을 분석하려면 이미지를 볼 수 있는 LLM이 필요합니다. 설정에서 Claude CLI를 사용하도록 선택해 주세요.",
      "LLM_VISION_UNSUPPORTED",
      400,
    );
  }
  const cache = await readCache(cachePath);
  const next = {};
  const missing = [];
  let fromPrompts = 0;
  for (const file of files) {
    if (cache[file.key]) {
      next[file.key] = cache[file.key];
      if (String(cache[file.key]).startsWith(PROMPT_PREFIX)) fromPrompts += 1;
      continue;
    }
    // A picture that still carries the prompt it was made from needs no looking at: the prompt says it better.
    const prompt = await readFile(file.path).then(readImagePrompt, () => "");
    if (prompt) {
      next[file.key] = PROMPT_PREFIX + prompt;
      fromPrompts += 1;
    } else {
      missing.push(file);
    }
  }

  const batches = [];
  for (let at = 0; at < missing.length; at += BATCH_SIZE) batches.push(missing.slice(at, at + BATCH_SIZE));
  let cursor = 0;
  let lastError = null;
  async function worker() {
    while (cursor < batches.length) {
      const batch = batches[cursor];
      cursor += 1;
      try {
        const described = await describeBatch(batch, client);
        for (const file of batch) if (described.has(file.name)) next[file.key] = described.get(file.name);
      } catch (error) {
        lastError = error;
      }
      // Saved as it goes, so a long first run that is interrupted does not start over.
      await writeCache(cachePath, next).catch(() => undefined);
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, batches.length) }, worker));

  const descriptions = files.map((file) => next[file.key]).filter(Boolean);
  if (!descriptions.length) throw lastError ?? fail("그림을 분석하지 못했습니다.", "ALBUM_REFERENCE_EMPTY");
  // Only the pictures that are still in the folder stay in the cache.
  await writeCache(cachePath, next).catch(() => undefined);
  return { descriptions, analyzed: missing.length, total: files.length, unreadable: files.length - descriptions.length, fromPrompts };
}

const MERGE_SYSTEM = `You write the album cover style list for a song generator, from descriptions of reference pictures.
Answer with one JSON object only, no commentary and no code fence: {"items":["style phrase one","style phrase two"]}.

Rules:
- Every item is one English style description, rich and detailed, 350 to 700 characters, on one line, as comma separated phrases, with no numbering, no bullet and no quotation marks.
- Each item covers concretely: the medium and technique and how it is rendered, the colour palette with specific colour names, the surface and texture, the light and shadow, the composition (framing, distance, negative space, depth) and the mood.
- Stay faithful to the reference descriptions: each item must be a look that really appears in them. Do not invent looks that are not there.
- A description that begins with "Generation prompt:" is the exact prompt that made that picture. Take its wording for the medium, palette, texture, light and composition, and drop what it says about the particular subject.
- Descriptions that describe nearly the same look are one group. Cover every group; a group with many pictures may get more items than a group with one picture, each item being a different variation of that look (another palette, another subject distance, another light) that still belongs to the group.
- Describe the look, not the story: no particular people, animals, buildings or places, and never any text, letters, logos, captions or artist names.
- The items must differ clearly from each other.`;

function cleanStyle(value) {
  const item = String(value ?? "")
    .trim()
    .replace(/^(?:[-*+•]|\d+[.)])\s+/, "")
    .replace(/^[\s"'`“”‘’]+/, "")
    .replace(/[\s"'`“”‘’]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
  return item.length >= MIN_STYLE_LENGTH && item.length <= MAX_STYLE_LENGTH ? item : "";
}

/**
 * Writes `count` style phrases from the pictures of the folder. Returns null when the folder holds no picture, so
 * the caller can make the list the ordinary way; throws when there are pictures and the model cannot look at them.
 */
export async function generateAlbumFromReferences({ dir, count, text = "", client, cachePath }) {
  const files = await listReferenceImages(dir);
  if (!files.length) return null;
  const wanted = Math.min(100, Math.max(1, Math.floor(Number(count)) || 1));
  const { descriptions, analyzed, total, unreadable, fromPrompts } = await describeReferences({ files, client, cachePath });
  const request = String(text ?? "").trim().slice(0, 2000);

  const items = [];
  let lastError = null;
  for (let round = 0; round < MERGE_ROUNDS && items.length < wanted; round += 1) {
    const ask = wanted - items.length;
    const user = [
      `Write ${ask} style phrases from these ${descriptions.length} reference picture descriptions:`,
      ...descriptions.map((line, index) => `${index + 1}. ${line}`),
      request ? `Extra request, applied only where it fits the references: ${request}` : "",
      items.length ? `Already written, do not repeat: ${items.join(" | ")}` : "",
      `JSON shape: {"items":["first style phrase","second style phrase"]}`,
    ].filter(Boolean).join("\n");
    const parsed = parseJson(await client.complete(MERGE_SYSTEM, user));
    if (!parsed) {
      lastError = fail("LLM 응답에서 JSON 객체를 찾지 못했습니다.", "LLM_RESPONSE_NOT_JSON");
      continue;
    }
    for (const raw of Array.isArray(parsed.items) ? parsed.items : []) {
      const item = cleanStyle(raw);
      if (item && !items.some((existing) => existing.toLowerCase() === item.toLowerCase())) items.push(item);
    }
  }
  if (!items.length) throw lastError ?? fail("그림에서 화풍을 만들지 못했습니다.", "ALBUM_REFERENCE_EMPTY");
  return { items: items.slice(0, wanted), requested: wanted, shortBy: Math.max(0, wanted - items.length), pictures: total, analyzed, unreadable, fromPrompts };
}
