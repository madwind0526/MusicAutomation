import assert from "node:assert/strict";
import { mkdir, mkdtemp, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { describeReferences, generateAlbumFromReferences, listReferenceImages } from "./album-reference.mjs";

async function setup(names = []) {
  const root = await mkdtemp(path.join(os.tmpdir(), "album-ref-"));
  const dir = path.join(root, "album-cover");
  await mkdir(dir);
  for (const name of names) await writeFile(path.join(dir, name), "x");
  return { dir, cachePath: path.join(root, "cache.json") };
}

// A model that "looks" at the picture files named in the prompt and answers one phrase per file.
function visionClient({ merged } = {}) {
  const calls = { vision: [], text: [] };
  return {
    calls,
    async completeWithImages(system, user) {
      const names = [...user.matchAll(/^- (.+?): /gm)].map((match) => match[1]);
      calls.vision.push(names);
      return JSON.stringify({ items: names.map((file) => ({ file, style: `look of ${file}, muted palette, soft grain, one small figure` })) });
    },
    async complete(system, user) {
      calls.text.push(user);
      const items = merged ?? ["sepia fog photograph with a lone house and still water", "teal and coral flat illustration with one tiny figure"];
      return JSON.stringify({ items });
    },
  };
}

test("폴더에 그림 파일만 이름순으로 모은다", async () => {
  const { dir } = await setup(["b.png", "a.jpg", "c.webp", "notes.txt", "clip.mp4", "d.JPEG"]);
  assert.deepEqual((await listReferenceImages(dir)).map((file) => file.name), ["a.jpg", "b.png", "c.webp", "d.JPEG"]);
});

test("폴더가 없으면 그림이 없는 것과 같다", async () => {
  assert.deepEqual(await listReferenceImages(path.join(os.tmpdir(), "no-such-album-folder-xyz")), []);
});

test("그림이 하나도 없으면 null 을 돌려줘 평소 방식으로 만들게 한다", async () => {
  const { dir, cachePath } = await setup(["readme.txt"]);
  const client = visionClient();
  assert.equal(await generateAlbumFromReferences({ dir, count: 5, client, cachePath }), null);
  assert.equal(client.calls.vision.length, 0);
  assert.equal(client.calls.text.length, 0);
});

test("그림을 묶어서 분석하고 합쳐서 요청한 개수의 화풍을 만든다", async () => {
  const names = Array.from({ length: 8 }, (_, index) => `p${index}.jpg`);
  const { dir, cachePath } = await setup(names);
  const client = visionClient();
  const result = await generateAlbumFromReferences({ dir, count: 2, client, cachePath });

  assert.equal(result.items.length, 2);
  assert.equal(result.pictures, 8);
  assert.equal(result.analyzed, 8);
  assert.equal(client.calls.vision.flat().length, 8, "모든 그림을 한 번씩 본다");
  assert.ok(client.calls.vision.every((batch) => batch.length <= 6), "한 번에 6장까지");
  assert.match(client.calls.text[0], /Write 2 style phrases from these 8 reference picture descriptions/);
  assert.match(client.calls.text[0], /look of p0\.jpg/, "분석한 내용이 합치는 요청에 들어간다");
});

test("이미 분석한 그림은 다시 보지 않고 바뀌거나 새로 들어온 그림만 본다", async () => {
  const { dir, cachePath } = await setup(["a.jpg", "b.jpg"]);
  const first = visionClient();
  await generateAlbumFromReferences({ dir, count: 2, client: first, cachePath });
  assert.equal(first.calls.vision.flat().length, 2);

  const same = visionClient();
  const again = await generateAlbumFromReferences({ dir, count: 2, client: same, cachePath });
  assert.equal(same.calls.vision.length, 0, "그대로면 분석을 건너뛴다");
  assert.equal(again.analyzed, 0);

  await writeFile(path.join(dir, "c.jpg"), "new picture");
  await writeFile(path.join(dir, "a.jpg"), "changed picture content");
  await utimes(path.join(dir, "a.jpg"), new Date(), new Date(Date.now() + 5000));
  const changed = visionClient();
  const third = await generateAlbumFromReferences({ dir, count: 2, client: changed, cachePath });
  assert.deepEqual(changed.calls.vision.flat().sort(), ["a.jpg", "c.jpg"]);
  assert.equal(third.analyzed, 2);
});

test("폴더에서 지운 그림은 합치는 요청에 더 이상 들어가지 않는다", async () => {
  const { dir, cachePath } = await setup(["a.jpg", "gone.jpg"]);
  await generateAlbumFromReferences({ dir, count: 2, client: visionClient(), cachePath });
  const { rm } = await import("node:fs/promises");
  await rm(path.join(dir, "gone.jpg"));
  const client = visionClient();
  await generateAlbumFromReferences({ dir, count: 2, client, cachePath });
  assert.doesNotMatch(client.calls.text[0], /gone\.jpg/);
  assert.match(client.calls.text[0], /from these 1 reference/);
});

test("그림을 볼 수 없는 LLM 이면 임의로 만들지 않고 이유를 알려 준다", async () => {
  const { dir, cachePath } = await setup(["a.jpg"]);
  const textOnly = { async complete() { return "{}"; } };
  const files = await listReferenceImages(dir);
  await assert.rejects(
    () => describeReferences({ files, client: textOnly, cachePath }),
    (error) => error.code === "LLM_VISION_UNSUPPORTED" && /Claude CLI/.test(error.message),
  );
});

test("합친 결과가 모자라면 이미 쓴 것을 알려 주며 더 요청한다", async () => {
  const { dir, cachePath } = await setup(["a.jpg"]);
  const answers = [["a first usable look from the references with palette and texture", "tiny"], ["a second distinct look from the references with light and mood"]];
  const asked = [];
  const client = {
    ...visionClient(),
    async complete(system, user) {
      asked.push(user);
      return JSON.stringify({ items: answers.shift() ?? [] });
    },
  };
  const result = await generateAlbumFromReferences({ dir, count: 3, client, cachePath });
  // "tiny" is shorter than ten characters and is dropped; the next round is told what is already written.
  assert.equal(result.items.length, 2);
  assert.equal(result.shortBy, 1);
  assert.match(asked[1], /Already written/);
});

test("사용자의 요청 글은 그림에 맞는 범위에서만 반영하게 한다", async () => {
  const { dir, cachePath } = await setup(["a.jpg"]);
  const client = visionClient();
  await generateAlbumFromReferences({ dir, count: 2, text: "가을 느낌", client, cachePath });
  assert.match(client.calls.text[0], /Extra request, applied only where it fits the references: 가을 느낌/);
});

// ---------- prompts stored in the picture files, and rich descriptions ----------

const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// A PNG that carries one text chunk, the way image tools store the prompt they made the picture from.
function pngWithText(key, value) {
  const body = Buffer.concat([Buffer.from(key, "latin1"), Buffer.from([0]), Buffer.from(value, "utf8")]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  const chunk = Buffer.concat([length, Buffer.from("tEXt"), body, Buffer.alloc(4)]);
  const end = Buffer.concat([Buffer.alloc(4), Buffer.from("IEND"), Buffer.alloc(4)]);
  return Buffer.concat([PNG_HEAD, chunk, end]);
}

test("파일에 생성 프롬프트가 들어 있는 그림은 보지 않고 그 프롬프트를 쓴다", async () => {
  const { dir, cachePath } = await setup(["plain.jpg"]);
  const prompt = "heavily textured watercolor portrait of a pale girl with coral pink hair, cold-press paper grain, soft diffused light";
  await writeFile(path.join(dir, "made.png"), pngWithText("parameters", prompt + "\nNegative prompt: blurry\nSteps: 20"));

  const client = visionClient();
  const result = await generateAlbumFromReferences({ dir, count: 2, client, cachePath });
  assert.deepEqual(client.calls.vision.flat(), ["plain.jpg"], "프롬프트가 있는 그림은 보지 않는다");
  assert.equal(result.fromPrompts, 1);
  assert.match(client.calls.text[0], /Generation prompt: heavily textured watercolor portrait of a pale girl/);
  assert.doesNotMatch(client.calls.text[0], /Negative prompt/);
});

test("프롬프트가 든 그림은 다시 만들 때도 프롬프트로 센다", async () => {
  const { dir, cachePath } = await setup([]);
  await writeFile(path.join(dir, "fog.png"), pngWithText("Description", "ink wash landscape with drifting fog and a lone boat on still water, pale grey palette, soft light"));
  const first = await generateAlbumFromReferences({ dir, count: 1, client: visionClient(), cachePath });
  const second = await generateAlbumFromReferences({ dir, count: 1, client: visionClient(), cachePath });
  assert.equal(first.fromPrompts, 1);
  assert.equal(second.fromPrompts, 1);
  assert.equal(second.analyzed, 0);
});

test("그림을 보는 요청은 풍부하고 구체적인 설명을 요구한다", async () => {
  const { dir, cachePath } = await setup(["a.jpg"]);
  const seen = [];
  const client = {
    ...visionClient(),
    async completeWithImages(system) {
      seen.push(system);
      return JSON.stringify({ items: [{ file: "a.jpg", style: "x".repeat(60) }] });
    },
  };
  await generateAlbumFromReferences({ dir, count: 1, client, cachePath });
  assert.match(seen[0], /350 to 700 characters/);
  assert.match(seen[0], /colour palette with specific colour names/);
});

test("합치는 요청은 생성 프롬프트의 표기를 설명하고 풍부한 길이를 요구한다", async () => {
  const { dir, cachePath } = await setup(["a.jpg"]);
  const systems = [];
  const client = {
    ...visionClient(),
    async complete(system) {
      systems.push(system);
      return JSON.stringify({ items: ["a rich and detailed look with palette, texture, light, composition and mood described"] });
    },
  };
  await generateAlbumFromReferences({ dir, count: 1, client, cachePath });
  assert.match(systems[0], /begins with "Generation prompt:"/);
  assert.match(systems[0], /350 to 700 characters/);
});
