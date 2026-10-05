import assert from "node:assert/strict";
import test from "node:test";

import {
  buildComfyPrompt,
  COMFY_AUTO_ORDER,
  COMFY_PROFILES,
  fetchPhoto,
  findCoverImage,
  generateComfyImage,
  graphicColors,
  imageExtension,
  pickPhoto,
  planCover,
  stripTextProneSubjects,
  wrapTitle,
} from "./cover-art.mjs";

const hit = (id, width, height) => ({ id, imageWidth: width, imageHeight: height, largeImageURL: `https://img/${id}.jpg` });

test("사진은 16:9에 가까운 것을 먼저 고르고 너무 작은 것은 뺀다", () => {
  const hits = [hit("square", 2000, 2000), hit("wide", 1920, 1080), hit("small", 800, 450), hit("tall", 1000, 2000)];
  assert.equal(pickPhoto(hits, 0).id, "wide");
  assert.equal(pickPhoto([hit("small", 800, 450)], 0), null);
});

test("같은 검색 결과라도 곡마다 다른 사진이 고르게 돌아간다", () => {
  const hits = Array.from({ length: 30 }, (_, index) => hit(`p${index}`, 1920, 1080 + index));
  const ids = new Set([0, 1, 2, 3, 4].map((seed) => pickPhoto(hits, seed).id));
  assert.equal(ids.size, 5);
});

test("키가 없으면 웹 사진을 찾지 않는다", async () => {
  assert.equal(await fetchPhoto({ apiKey: "", queries: ["rain"], seed: 1, fetchImpl: () => assert.fail("no request") }), null);
});

test("첫 검색어에 결과가 없으면 다음 검색어로 넘어간다", async () => {
  const asked = [];
  const fetchImpl = async (url) => {
    if (String(url).startsWith("https://pixabay.com/api/")) {
      const query = new URL(url).searchParams.get("q");
      asked.push(query);
      return { ok: true, json: async () => ({ hits: query === "second idea" ? [hit("a", 1920, 1080)] : [] }) };
    }
    return { ok: true, arrayBuffer: async () => Uint8Array.from([1, 2, 3]).buffer };
  };
  const buffer = await fetchPhoto({ apiKey: "k", queries: ["first idea", "second idea"], seed: 0, fetchImpl });
  assert.deepEqual(asked, ["first idea", "second idea"]);
  assert.equal(buffer.length, 3);
});

test("ComfyUI 모델은 설치된 파일을 보고 골라 자동 순서는 Krea2가 먼저다", () => {
  assert.equal(COMFY_AUTO_ORDER[0], "krea2");
  const info = {
    UNETLoader: { input: { required: { unet_name: [["Krea\\krea2_turbo_fp8_scaled.safetensors", "Z-image\\z_image_turbo_bf16.safetensors"]] } } },
    CLIPLoader: { input: { required: { clip_name: [["Qwen\\qwen3vl_4b_fp8_scaled.safetensors", "Qwen\\qwen_3_4b_fp8_mixed.safetensors"]] } } },
    VAELoader: { input: { required: { vae_name: [["qwen\\qwen_image_vae.safetensors", "ae.safetensors"]] } } },
  };
  assert.equal(COMFY_PROFILES.krea2.pick(info).unet, "Krea\\krea2_turbo_fp8_scaled.safetensors");
  assert.ok(COMFY_PROFILES.zimage.pick(info));
  assert.equal(COMFY_PROFILES.flux2.pick(info), null, "flux2 files are not installed in this fake info");
});

test("모델별 워크플로는 공식 템플릿의 스텝과 노드를 쓴다", () => {
  const models = { unet: "u", clip: "c", vae: "v" };
  const krea = COMFY_PROFILES.krea2.build({ models, prompt: "p", seed: 1, width: 1280, height: 1280 });
  assert.equal(krea[7].inputs.steps, 8);
  assert.equal(krea[2].inputs.type, "krea2");
  assert.deepEqual(krea[6].inputs, { width: 1280, height: 1280, batch_size: 1 });
  const flux = COMFY_PROFILES.flux2.build({ models, prompt: "p", seed: 1, width: 1280, height: 1280 });
  assert.equal(flux[7].class_type, "Flux2Scheduler");
  assert.equal(flux[7].inputs.steps, 4);
  const qwen = COMFY_PROFILES.qwen.build({ models, prompt: "p", seed: 1, width: 1280, height: 1280 });
  assert.equal(qwen[2].inputs.type, "qwen_image");
});

test("ComfyUI가 꺼져 있으면 null로 넘어간다", async () => {
  const result = await generateComfyImage({ endpoint: "http://127.0.0.1:1", prompt: "p", seed: 1, fetchImpl: async () => { throw new Error("refused"); } });
  assert.equal(result, null);
});

test("그림에는 글씨를 넣지 않게 하고 꼭 필요하면 영어로만 쓰게 한다", () => {
  const prompt = buildComfyPrompt("A quiet street at night.", "indie folk ballad");
  assert.match(prompt, /no visible lettering at all/);
  assert.match(prompt, /read in English only/);
  assert.match(prompt, /never Korean Hangul, Japanese/);
  assert.match(prompt, /no title, caption or watermark text/);
  assert.equal(/[가-힣぀-ヿ]/.test(prompt), false, "the prompt itself never carries Korean or Japanese");
});

test("이미지 프롬프트에는 장면과 분위기만 들어가고 가수 표현은 뺀다", () => {
  const prompt = buildComfyPrompt("A rainy window.", "Style: indie ballad, Vocals are male and female duet, Tempo slow");
  assert.match(prompt, /Scene: A rainy window\./);
  assert.equal(/\b(male|female|duet)\b/i.test(prompt), false);
  assert.equal(/[가-힣]/.test(prompt), false);
});

test("표지 기획은 영어 검색어만 남기고 실패하면 빈 계획을 돌려준다", async () => {
  const client = { complete: async () => 'noise {"queries":["rainy window night","한글 검색어","ab","lonely street lamp"],"scene":"A rainy window."} tail' };
  const plan = await planCover({ title: "창밖의 비", lyrics: "[Verse]\n비가 내린다", style: "ballad" }, client);
  assert.deepEqual(plan.queries, ["rainy window night", "lonely street lamp"]);
  assert.equal(plan.scene, "A rainy window.");

  assert.deepEqual(await planCover({ title: "제목" }, { complete: async () => "not json" }), { queries: [], scene: "" });
  assert.deepEqual(await planCover({ title: "제목" }, null), { queries: [], scene: "" });
});

test("ComfyUI → 웹 사진 → 그래픽 순서로 시도하고 앞이 안 되면 넘어간다", async () => {
  const calls = [];
  const source = (name, value) => async () => {
    calls.push(name);
    if (value instanceof Error) throw value;
    return value;
  };
  const found = await findCoverImage({
    sources: { comfy: source("comfy", new Error("꺼져 있음")), web: source("web", null), graphic: source("graphic", Buffer.from("g")) },
  });
  assert.deepEqual(calls, ["comfy", "web", "graphic"]);
  assert.equal(found.source, "graphic");
  assert.equal(found.notes.length, 2);
});

test("앞 순서에서 이미지를 얻으면 나머지는 시도하지 않는다", async () => {
  const calls = [];
  const found = await findCoverImage({
    sources: {
      comfy: async () => { calls.push("comfy"); return Buffer.from("c"); },
      web: async () => { calls.push("web"); return Buffer.from("w"); },
    },
  });
  assert.equal(found.source, "comfy");
  assert.deepEqual(calls, ["comfy"]);
});

test("순서를 바꿔 웹 사진을 먼저 쓸 수 있다", async () => {
  const found = await findCoverImage({
    order: ["web", "comfy"],
    sources: { web: async () => Buffer.from("w"), comfy: async () => Buffer.from("c") },
  });
  assert.equal(found.source, "web");
});

test("모든 곳에서 못 찾으면 이미지 없이 사유만 돌려준다", async () => {
  const found = await findCoverImage({ sources: { web: async () => null, comfy: async () => null, graphic: async () => null } });
  assert.equal(found.buffer, null);
  assert.equal(found.notes.length, 3);
});

test("그래픽 색은 제목이 같으면 같고 다르면 달라진다", () => {
  assert.deepEqual(graphicColors("창밖의 비"), graphicColors("창밖의 비"));
  assert.notDeepEqual(graphicColors("창밖의 비"), graphicColors("새벽 4시"));
});

test("긴 제목은 줄을 나눈다", () => {
  const lines = wrapTitle("그래도 내일은 웃어야 해 정말로 그렇게 하고 싶어");
  assert.ok(lines.length >= 2 && lines.length <= 3);
});

test("이미지 형식은 파일 앞머리로 알아본다", () => {
  assert.equal(imageExtension(Buffer.from([0x89, 0x50, 0x4e, 0x47, 1])), ".png");
  assert.equal(imageExtension(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), ".jpg");
});

test("간판이 따라오는 소재는 장면에서 걸러 낸다", () => {
  assert.equal(
    stripTextProneSubjects("A lonely convenience store at night with a glowing shop sign and a poster, wet street."),
    "A lonely softly lit building at night, wet street.",
  );
  assert.equal(stripTextProneSubjects("A figure under a street lamp beside a bus stop sign, wet road."), "A figure under a street lamp, wet road.");
  assert.equal(/store|sign|poster|menu/i.test(stripTextProneSubjects("A cafe window with a menu board and a sign.")), false);
  assert.equal(stripTextProneSubjects("Rain on an empty bus stop bench."), "Rain on an empty bus stop bench.");
});

test("계획의 장면에서도 글씨가 따라오는 소재를 뺀다", async () => {
  const client = { complete: async () => '{"queries":["wet street night","warm window light","lonely figure"],"scene":"A convenience store with a neon sign on a wet street at 2 AM."}' };
  const plan = await planCover({ title: "제목", lyrics: "가사", style: "ballad" }, client);
  assert.equal(/store|sign/i.test(plan.scene), false);
  assert.match(plan.scene, /wet street/);
});

test("장면이 비거나 영어가 아니면 검색어로 장면을 만든다", async () => {
  const client = { complete: async () => '{"queries":["rainy window night","empty street lamp","quiet harbor"],"scene":"새벽 거리의 편의점"}' };
  const plan = await planCover({ title: "제목", lyrics: "가사", style: "ballad" }, client);
  assert.equal(plan.scene, "rainy window night, empty street lamp.");
});
