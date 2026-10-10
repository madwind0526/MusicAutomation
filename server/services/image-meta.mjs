import { inflateSync } from "node:zlib";

/**
 * The prompt that made a picture, when the file still carries it. Image tools write it into the file in different
 * places: PNG text chunks (the "parameters" of Stable Diffusion UIs, the "prompt" workflow of ComfyUI), XMP packets
 * (Midjourney and others put it in the description), the EXIF description and comment fields, and JPEG comments.
 * Pictures saved from social sites usually have all of it stripped; then this returns an empty string.
 */

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_PROMPT_LENGTH = 1500;

// What a tool writes about itself rather than about the picture.
const NOT_A_PROMPT = /^(?:created|made|generated|edited|exported|processed|saved|screenshot|copyright|photo|image|picture|untitled|adobe|photoshop|canva|instagram|facebook|www\.|https?:)/i;

function decodeEntities(text) {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, "&");
}

/** A text that reads like a prompt: several words, not a tool signature. Trailing generator settings are cut off. */
export function cleanPrompt(value) {
  let text = String(value ?? "").replace(/\0/g, "").replace(/\r/g, "").trim();
  if (!text) return "";
  // Stable Diffusion "parameters": the prompt, then "Negative prompt:" and a line of settings.
  text = text.split(/\n\s*Negative prompt:/i)[0].split(/\n\s*Steps:\s*\d+/i)[0];
  // Midjourney: the prompt ends where its parameters and job link begin.
  text = text.replace(/\s+--(?:ar|v|s|c|q|style|stylize|chaos|niji|iw|seed|no)\s+[^\s]+/gi, " ").replace(/\s*Job ID:.*$/is, "");
  text = text.replace(/\s+/g, " ").trim();
  if (text.length < 30 || NOT_A_PROMPT.test(text)) return "";
  if (text.split(/\s+/).length < 6) return "";
  return text.slice(0, MAX_PROMPT_LENGTH);
}

/** The positive texts of a ComfyUI workflow ("prompt" chunk): the longest text input of a text-encode node. */
function promptFromComfyJson(raw) {
  let graph;
  try {
    graph = JSON.parse(raw);
  } catch {
    return "";
  }
  const texts = [];
  for (const node of Object.values(graph ?? {})) {
    if (!node || typeof node !== "object") continue;
    const text = node.inputs?.text;
    if (typeof text === "string" && /CLIPTextEncode|TextEncode|Prompt/i.test(String(node.class_type ?? ""))) texts.push(text);
  }
  texts.sort((a, b) => b.length - a.length);
  return texts[0] ?? "";
}

function fromPngChunks(buf) {
  const found = {};
  let at = 8;
  while (at + 12 <= buf.length) {
    const length = buf.readUInt32BE(at);
    const type = buf.toString("latin1", at + 4, at + 8);
    const body = buf.subarray(at + 8, at + 8 + length);
    try {
      if (type === "tEXt") {
        const split = body.indexOf(0);
        if (split > 0) found[body.toString("latin1", 0, split)] = body.toString("utf8", split + 1);
      } else if (type === "zTXt") {
        const split = body.indexOf(0);
        if (split > 0) found[body.toString("latin1", 0, split)] = inflateSync(body.subarray(split + 2)).toString("utf8");
      } else if (type === "iTXt") {
        const split = body.indexOf(0);
        if (split > 0) {
          const compressed = body[split + 1] === 1;
          let cursor = split + 3;
          cursor = body.indexOf(0, cursor) + 1; // language tag
          cursor = body.indexOf(0, cursor) + 1; // translated keyword
          const data = body.subarray(cursor);
          found[body.toString("latin1", 0, split)] = (compressed ? inflateSync(data) : data).toString("utf8");
        }
      }
    } catch {
      // A damaged chunk only loses that one text.
    }
    at += 12 + length;
    if (type === "IEND") break;
  }
  const candidates = [];
  if (found.parameters) candidates.push(found.parameters);
  if (found.prompt) candidates.push(promptFromComfyJson(found.prompt) || found.prompt);
  if (found.Description) candidates.push(found.Description);
  if (found.Comment) {
    try {
      const parsed = JSON.parse(found.Comment);
      candidates.push(parsed?.prompt ?? "");
    } catch {
      candidates.push(found.Comment);
    }
  }
  if (found.Title) candidates.push(found.Title);
  return candidates;
}

function fromXmp(text) {
  const start = text.indexOf("<x:xmpmeta");
  if (start < 0) return [];
  const end = text.indexOf("</x:xmpmeta>", start);
  const packet = text.slice(start, end > 0 ? end : undefined);
  const out = [];
  for (const tag of ["dc:description", "exif:UserComment", "dc:title", "photoshop:Headline"]) {
    const block = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`).exec(packet);
    if (!block) continue;
    const li = /<rdf:li[^>]*>([\s\S]*?)<\/rdf:li>/.exec(block[1]);
    out.push(decodeEntities((li ? li[1] : block[1]).replace(/<[^>]+>/g, "")));
  }
  const attribute = /\bdc:description="([^"]+)"/.exec(packet);
  if (attribute) out.push(decodeEntities(attribute[1]));
  return out;
}

/** The text fields of a TIFF/EXIF block: the image description, the user comment and the Windows comment. */
function fromExif(tiff) {
  if (tiff.length < 8) return [];
  const little = tiff.toString("latin1", 0, 2) === "II";
  const u16 = (at) => (little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
  const u32 = (at) => (little ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at));
  const out = [];
  const readIfd = (offset) => {
    if (offset + 2 > tiff.length) return;
    const count = u16(offset);
    for (let index = 0; index < count; index += 1) {
      const entry = offset + 2 + index * 12;
      if (entry + 12 > tiff.length) break;
      const tag = u16(entry);
      const type = u16(entry + 2);
      const size = u32(entry + 4) * (type === 3 ? 2 : type === 4 ? 4 : 1);
      const valueAt = size <= 4 ? entry + 8 : u32(entry + 8);
      if (valueAt + size > tiff.length) continue;
      const bytes = tiff.subarray(valueAt, valueAt + size);
      if (tag === 0x010e) out.push(bytes.toString("utf8"));
      else if (tag === 0x9286 && bytes.length > 8) {
        const charset = bytes.toString("latin1", 0, 8);
        out.push(/UNICODE/.test(charset) ? bytes.subarray(8).toString(little ? "utf16le" : "utf16le") : bytes.subarray(8).toString("utf8"));
      } else if (tag === 0x9c9c || tag === 0x9c9b || tag === 0x9c9f) out.push(bytes.toString("utf16le"));
      else if (tag === 0x8769) readIfd(u32(entry + 8));
    }
  };
  try {
    readIfd(u32(4));
  } catch {
    // A damaged block only loses its fields.
  }
  return out;
}

function fromJpeg(buf) {
  const out = [];
  let at = 2;
  while (at + 4 <= buf.length && buf[at] === 0xff) {
    const marker = buf[at + 1];
    if (marker === 0xda || marker === 0xd9) break;
    const length = buf.readUInt16BE(at + 2);
    const body = buf.subarray(at + 4, at + 2 + length);
    if (marker === 0xfe) out.push(body.toString("utf8"));
    else if (marker === 0xe1) {
      if (body.toString("latin1", 0, 6) === "Exif\0\0") out.push(...fromExif(body.subarray(6)));
      else if (body.toString("latin1", 0, 28).startsWith("http://ns.adobe.com/xap/1.0/")) out.push(...fromXmp(body.toString("utf8")));
    }
    at += 2 + length;
  }
  return out;
}

function fromWebp(buf) {
  const out = [];
  let at = 12;
  while (at + 8 <= buf.length) {
    const type = buf.toString("latin1", at, at + 4);
    const length = buf.readUInt32LE(at + 4);
    const body = buf.subarray(at + 8, at + 8 + length);
    if (type === "EXIF") out.push(...fromExif(body.toString("latin1", 0, 6) === "Exif\0\0" ? body.subarray(6) : body));
    else if (type === "XMP ") out.push(...fromXmp(body.toString("utf8")));
    at += 8 + length + (length % 2);
  }
  return out;
}

/** The generation prompt stored in a picture file, or "" when there is none. */
export function readImagePrompt(buf) {
  let candidates = [];
  try {
    if (buf.length > 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE)) candidates = fromPngChunks(buf);
    else if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) candidates = fromJpeg(buf);
    else if (buf.length > 12 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") candidates = fromWebp(buf);
  } catch {
    return "";
  }
  for (const candidate of candidates) {
    const prompt = cleanPrompt(candidate);
    if (prompt) return prompt;
  }
  return "";
}
