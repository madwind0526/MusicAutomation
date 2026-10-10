import assert from "node:assert/strict";
import test from "node:test";
import { deflateSync } from "node:zlib";
import { cleanPrompt, readImagePrompt } from "./image-meta.mjs";

const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type, body) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  return Buffer.concat([length, Buffer.from(type, "latin1"), body, Buffer.alloc(4)]);
}
const png = (...chunks) => Buffer.concat([PNG_HEAD, ...chunks, chunk("IEND", Buffer.alloc(0))]);
const text = (key, value) => chunk("tEXt", Buffer.concat([Buffer.from(key, "latin1"), Buffer.from([0]), Buffer.from(value, "utf8")]));

const PROMPT = "watercolor portrait of a pale girl with coral pink hair, cold-press paper texture, soft diffused light";

test("PNG 의 parameters 에서 프롬프트만 꺼내고 부정 프롬프트와 설정은 버린다", () => {
  const value = `${PROMPT}\nNegative prompt: blurry, text\nSteps: 30, Sampler: Euler, CFG scale: 7`;
  assert.equal(readImagePrompt(png(text("parameters", value))), PROMPT);
});

test("ComfyUI 의 prompt 워크플로에서 가장 긴 텍스트 입력을 프롬프트로 쓴다", () => {
  const workflow = JSON.stringify({
    "3": { class_type: "KSampler", inputs: { seed: 1 } },
    "6": { class_type: "CLIPTextEncode", inputs: { text: PROMPT } },
    "7": { class_type: "CLIPTextEncode", inputs: { text: "blurry, watermark, low quality, ugly, bad anatomy" } },
  });
  assert.equal(readImagePrompt(png(text("prompt", workflow))), PROMPT);
});

test("압축된 PNG 텍스트도 읽는다", () => {
  const body = Buffer.concat([Buffer.from("Description\0", "latin1"), Buffer.from([0]), deflateSync(Buffer.from(PROMPT))]);
  assert.equal(readImagePrompt(png(chunk("zTXt", body))), PROMPT);
});

test("JPEG 의 XMP 설명에서 Midjourney 식 프롬프트를 읽고 매개변수는 뺀다", () => {
  const xmp = `http://ns.adobe.com/xap/1.0/\0<x:xmpmeta><rdf:RDF><rdf:Description><dc:description><rdf:Alt><rdf:li xml:lang="x-default">${PROMPT} --ar 3:4 --v 6.1 Job ID: 1234-abcd</rdf:li></rdf:Alt></dc:description></rdf:Description></rdf:RDF></x:xmpmeta>`;
  const segment = Buffer.from(xmp, "utf8");
  const length = Buffer.alloc(2);
  length.writeUInt16BE(segment.length + 2);
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1]), length, segment, Buffer.from([0xff, 0xda, 0, 2, 0xff, 0xd9])]);
  assert.equal(readImagePrompt(jpeg), PROMPT);
});

test("JPEG 의 EXIF 이미지 설명을 읽는다", () => {
  const description = Buffer.from(`${PROMPT}\0`, "utf8");
  // TIFF header (little endian), one IFD entry: ImageDescription (0x010e), ASCII, count, offset to the text.
  const header = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00]);
  const entry = Buffer.alloc(2 + 12 + 4);
  entry.writeUInt16LE(1, 0);
  entry.writeUInt16LE(0x010e, 2);
  entry.writeUInt16LE(2, 4);
  entry.writeUInt32LE(description.length, 6);
  entry.writeUInt32LE(8 + entry.length, 10);
  const tiff = Buffer.concat([header, entry, description]);
  const segment = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(segment.length + 2);
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1]), length, segment, Buffer.from([0xff, 0xda, 0, 2, 0xff, 0xd9])]);
  assert.equal(readImagePrompt(jpeg), PROMPT);
});

test("메타데이터가 없거나 도구 서명뿐이면 빈 문자열이다", () => {
  assert.equal(readImagePrompt(png()), "");
  assert.equal(readImagePrompt(png(text("Software", "Adobe Photoshop 25.0 (Windows)"))), "");
  assert.equal(readImagePrompt(png(text("Description", "Created with Canva for a social media post by someone"))), "");
  assert.equal(readImagePrompt(Buffer.from("not an image at all")), "");
  assert.equal(readImagePrompt(Buffer.alloc(0)), "");
});

test("프롬프트가 너무 짧거나 단어가 적으면 쓰지 않는다", () => {
  assert.equal(cleanPrompt("a cat"), "");
  assert.equal(cleanPrompt("sunset"), "");
  assert.equal(cleanPrompt("one two three four five six seven eight nine ten eleven"), "one two three four five six seven eight nine ten eleven");
});

test("망가진 파일은 오류 없이 빈 문자열을 돌려준다", () => {
  const broken = Buffer.concat([PNG_HEAD, Buffer.from([0, 0, 255, 255]), Buffer.from("tEXt")]);
  assert.equal(readImagePrompt(broken), "");
  assert.equal(readImagePrompt(Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff])), "");
});
