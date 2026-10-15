import assert from "node:assert/strict";
import test from "node:test";

import {
  buildComfyPrompt,
  COMFY_AUTO_ORDER,
  COMFY_PROFILES,
  fetchPhoto,
  findCoverImage,
  generateComfyImage,
  listComfyModels,
  normalizeCoverModel,
  startComfyUi,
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

// ---------- the model chosen in the settings ----------

const option = (node, field, names) => ({ [node]: { input: { required: { [field]: [names] } } } });

const qwen21Info = (extra = {}) => ({
  ...option("UNETLoader", "unet_name", ["Krea\\krea2_turbo_fp8_scaled.safetensors", "Qwen\\qwen_image_2.1_int8_convrot.safetensors", "Qwen\\qwen_image_2.1_turbo_int8_convrot.safetensors"]),
  ...option("CLIPLoader", "clip_name", ["Qwen\\qwen3vl_8b_int8_convrot.safetensors", "Qwen\\qwen3vl_4b_fp8_scaled.safetensors"]),
  ...option("VAELoader", "vae_name", ["qwen\\qwen_image_2.1_vae_bf16.safetensors", "qwen\\qwen_image_vae.safetensors"]),
  TextEncodeQwenImage21: { input: { required: {} } },
  ...extra,
});

test("앨범 그림 모델은 알려진 선택만 받고 그 밖은 Krea2 이다", () => {
  for (const choice of ["zimage", "krea2", "qwen21"]) assert.equal(normalizeCoverModel(choice), choice);
  for (const bad of [undefined, "", "auto", "qwen", "flux2", "KREA2", 5, null]) assert.equal(normalizeCoverModel(bad), "krea2");
});

test("Qwen Image 2.1 은 2.1 전용 노드와 파일이 모두 있어야 고른다", () => {
  const found = COMFY_PROFILES.qwen21.pick(qwen21Info());
  assert.equal(found.unet, "Qwen\\qwen_image_2.1_int8_convrot.safetensors", "터보가 아닌 본 모델을 먼저 쓴다");
  assert.equal(found.clip, "Qwen\\qwen3vl_8b_int8_convrot.safetensors");
  assert.equal(found.vae, "qwen\\qwen_image_2.1_vae_bf16.safetensors");
  assert.equal(found.turbo, false);

  const withoutNode = qwen21Info();
  delete withoutNode.TextEncodeQwenImage21;
  assert.equal(COMFY_PROFILES.qwen21.pick(withoutNode), null, "전용 노드가 없는 ComfyUI 는 쓸 수 없다");
  assert.equal(COMFY_PROFILES.qwen21.pick(qwen21Info(option("VAELoader", "vae_name", ["qwen\\qwen_image_vae.safetensors"]))), null, "2.1 전용 VAE 가 없으면 쓸 수 없다");
});

test("본 모델이 없고 터보만 있으면 터보를 짧은 스텝으로 쓴다", () => {
  const info = qwen21Info(option("UNETLoader", "unet_name", ["Qwen\\qwen_image_2.1_turbo_int8_convrot.safetensors"]));
  const models = COMFY_PROFILES.qwen21.pick(info);
  assert.equal(models.turbo, true);
  assert.equal(COMFY_PROFILES.qwen21.build({ models, prompt: "p", seed: 1, width: 1280, height: 1280 })[6].inputs.steps, 8);
});

test("Qwen Image 2.1 워크플로는 공식 템플릿의 스텝, cfg, 인코딩 노드를 쓴다", () => {
  const models = { unet: "u", clip: "c", vae: "v", turbo: false };
  const flow = COMFY_PROFILES.qwen21.build({ models, prompt: "a prompt", seed: 7, width: 1280, height: 1280 });
  assert.equal(flow[2].inputs.type, "qwen_image");
  assert.equal(flow[4].class_type, "TextEncodeQwenImage21");
  assert.equal(flow[4].inputs.prompt, "a prompt");
  assert.deepEqual(flow[6].inputs.negative, ["4", 1]);
  assert.equal(flow[6].inputs.steps, 25);
  assert.equal(flow[6].inputs.cfg, 1);
  assert.equal(flow[6].inputs.sampler_name, "euler");
  assert.deepEqual(flow[5].inputs, { width: 1280, height: 1280, batch_size: 1 });
});

// A ComfyUI that answers object_info and runs a prompt, recording which workflow it was given.
function fakeComfy(info, { alive = true } = {}) {
  const posted = [];
  const fetchImpl = async (url, init = {}) => {
    const address = String(url);
    if (address.includes("/system_stats")) return { ok: alive, json: async () => ({}) };
    const node = /object_info\/(\w+)/.exec(address)?.[1];
    if (node) return { ok: Boolean(info[node]), json: async () => ({ [node]: info[node] }) };
    if (address.endsWith("/prompt")) {
      posted.push(JSON.parse(init.body).prompt);
      return { ok: true, json: async () => ({ prompt_id: "p1" }) };
    }
    if (address.includes("/history/")) return { ok: true, json: async () => ({ p1: { status: { completed: true }, outputs: { 9: { images: [{ filename: "a.png" }] } } } }) };
    if (address.includes("/view")) return { ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
    throw new Error("unexpected " + address);
  };
  return { posted, fetchImpl };
}

test("고른 모델이 있으면 자동 순서와 상관없이 그 모델의 워크플로로 그린다", async () => {
  const { posted, fetchImpl } = fakeComfy(qwen21Info());
  const image = await generateComfyImage({ endpoint: "http://c", prompt: "p", seed: 1, model: "qwen21", fetchImpl, sleep: async () => {} });
  assert.ok(image);
  assert.equal(posted[0][4].class_type, "TextEncodeQwenImage21");
});

test("고른 모델을 쓸 수 없으면 자동 순서의 다른 모델로 그린다", async () => {
  const withoutNode = qwen21Info();
  delete withoutNode.TextEncodeQwenImage21;
  const { posted, fetchImpl } = fakeComfy(withoutNode);
  const image = await generateComfyImage({ endpoint: "http://c", prompt: "p", seed: 1, model: "qwen21", fetchImpl, sleep: async () => {} });
  assert.ok(image, "그림은 그려진다");
  assert.equal(posted[0][2].inputs.type, "krea2", "Qwen 2.1 대신 Krea2 로 그린다");
});

test("모델 목록은 쓸 수 있는지와 못 쓰는 이유를 알려 준다", async () => {
  const withoutNode = qwen21Info();
  delete withoutNode.TextEncodeQwenImage21;
  const { fetchImpl } = fakeComfy(withoutNode);
  const status = await listComfyModels({ endpoint: "http://c", fetchImpl });
  assert.equal(status.comfyRunning, true);
  assert.deepEqual(status.models.map((model) => [model.id, model.available]), [["zimage", false], ["krea2", true], ["qwen21", false]]);
  assert.match(status.models.find((model) => model.id === "qwen21").reason, /TextEncodeQwenImage21.*업데이트/);
  assert.match(status.models.find((model) => model.id === "zimage").reason, /모델 파일이 ComfyUI에 없습니다/);

  const ready = await listComfyModels({ endpoint: "http://c", fetchImpl: fakeComfy(qwen21Info()).fetchImpl });
  assert.equal(ready.models.find((model) => model.id === "qwen21").available, true);
});

test("ComfyUI 가 꺼져 있으면 모든 모델이 쓸 수 없고 이유가 꺼져 있음이다", async () => {
  const status = await listComfyModels({ endpoint: "http://c", fetchImpl: async () => { throw new Error("refused"); } });
  assert.equal(status.comfyRunning, false);
  assert.ok(status.models.every((model) => !model.available && /꺼져/.test(model.reason)));
});

test("꺼진 ComfyUI는 SongYUE2 엔진으로 켜고 응답할 때까지 기다린다", async () => {
  const spawned = [];
  let calls = 0;
  const fetchImpl = async () => ({ ok: ++calls > 2 });
  const started = await startComfyUi({
    endpoint: "http://127.0.0.1:8190", enginePath: "E:/engine", fetchImpl, fileExists: () => true, sleep: async () => {},
    spawnImpl: (command, args, options) => { spawned.push({ command, args, options }); return { unref() {}, on() {} }; },
  });
  assert.equal(started, true);
  assert.equal(spawned.length, 1);
  assert.ok(spawned[0].args.includes("--use-ck-attention") && spawned[0].args.includes("8190"));
});

test("원격 주소이거나 엔진 폴더가 없으면 ComfyUI를 켜지 않는다", async () => {
  const spawnImpl = () => { throw new Error("must not start"); };
  assert.equal(await startComfyUi({ endpoint: "http://10.0.0.5:8190", enginePath: "E:/engine", fileExists: () => true, spawnImpl }), false);
  assert.equal(await startComfyUi({ endpoint: "http://127.0.0.1:8190", enginePath: "E:/engine", fileExists: () => false, spawnImpl }), false);
});
