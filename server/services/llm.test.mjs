import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  createChainClient,
  createFallbackLlmClient,
  generateInstructionItems,
  generateLyricsAndStyles,
  generateStylesForLyrics,
  LLM_FALLBACK_ORDER,
  MAX_STYLE_PROMPT_CHARS,
  neutralizeStyleLanguage,
  normalizeStyleLabels,
  STYLE_COUNT,
  STYLE_FORMAT_EXTRA_EXAMPLES,
  TARGET_STYLE_PROMPT_CHARS,
  translateLyrics,
} from "./llm.mjs";
import { instrumentalLyricPath } from "../songyue/request.mjs";
import { askCodexCli, CLI_PROVIDERS, isCliProvider, isCommandInstalled } from "./llm-cli.mjs";

// Several styles per song, all in the English format the user approved. They have to differ in genre,
// because the caller draws one of them at random instead of always taking the first.
const APPROVED_STYLE =
  "Style: Korean acoustic folk ballad with warm vocals, Fingerstyle acoustic guitar and light percussion create a gentle, storytelling atmosphere, " +
  "Vocals are intimate, natural, with spoken-like delivery in the intro, Tempo medium-slow, emphasizing sincerity and simplicity, " +
  "Mood: nostalgic, reflective, like sharing quiet thoughts while walking around a lake";

// The prompt SongYUE2 produced vocals the user likes with; llm.mjs shows it to the model as the reference.
const REFERENCE_STYLE =
  "Style: Korean soul ballad with warm, expressive vocals, Smooth electric piano and mellow bass groove lead the arrangement, " +
  "Vocals are emotional, dynamic, with subtle vibrato and heartfelt delivery, Tempo slow to medium, emphasizing sincerity and groove, " +
  "Mood: nostalgic, reflective, like uncovering hidden truths with deep emotion";

const INSTRUMENTAL_STYLE_EXAMPLE_FOR_TEST = "Jazz ballad, slow unhurried tempo, cinematic warmth and intimate close recording, warm piano sound, upright bass, soft brushed drums, gentle acoustic guitar";

const STYLE_GENRES = ["Acoustic Folk", "Jazz Pop", "City Pop", "Lo-fi R&B", "Indie Rock"];

/** A complete answer holding STYLE_COUNT alternatives, so the random draw has something to choose from. */
function styleSet(prompt = APPROVED_STYLE, genres = STYLE_GENRES) {
  return {
    styles: genres.slice(0, STYLE_COUNT).map((genre, index) => ({
      id: `style-${index + 1}`,
      genre,
      name: `${genre} take ${index + 1}`,
      description: "Fingerstyle guitar and a close, storytelling vocal.",
      tags: ["92 BPM", "Warm"],
      prompt,
    })),
  };
}

const styles = styleSet();

test("멜로디 모드는 한국어 가사와 스타일을 만든다", async () => {
  const responses = [JSON.stringify({ title: "밤의 편지", lyrics: "[Verse]\n창가에 별빛이 내려와" }), JSON.stringify(styles)];
  const client = { complete: async () => responses.shift() };
  const result = await generateLyricsAndStyles({ direction: "늦은 밤의 설렘", mode: "melody" }, client);
  assert.equal(result.title, "밤의 편지");
  assert.match(result.lyrics, /창가에/);
  assert.equal(result.styles.length, STYLE_COUNT);
});

test("연주곡 모드는 산문 가사 대신 data/instrumental-lyric.txt 템플릿을 쓴다", async () => {
  const responses = [
    JSON.stringify({ title: "새벽 항해", instrumentalPrompt: "Ambient piano, evolving strings, gentle percussion" }),
    JSON.stringify({ styles: Array.from({ length: STYLE_COUNT }, (_, index) => ({ id: `style-${index + 1}`, genre: `Ambient ${index + 1}`, name: `Felt ${index + 1}`, prompt: "Style: minimal ambient piano piece with solo felt piano, Felt piano carries the melody over soft pads, Tempo slow, Mood: warm" })) })
  ];
  const client = { complete: async () => responses.shift() };
  const result = await generateLyricsAndStyles({ direction: "새벽 바다", mode: "instrumental" }, client);
  // The saved sidecar must match what the SongYUE2 request sends, so both read the same file.
  assert.equal(result.lyrics, readFileSync(instrumentalLyricPath(), "utf8").replace(/^\uFEFF/, "").trim());
  assert.match(result.lyrics, /\[Verse 1\]/);
  assert.match(result.instrumentalPrompt, /Ambient piano/);
  assert.equal(result.styles.length, STYLE_COUNT);
});

test("기존 가사로 스타일을 다시 만들 때 가사는 그대로 유지된다", async () => {
  const prompts = [];
  const client = {
    complete: async (system, user) => {
      prompts.push(user);
      return JSON.stringify(styles);
    }
  };
  const lyrics = "[Verse]\n내가 손에 들린 사람은";
  const result = await generateStylesForLyrics({ direction: "그리움", title: "손에 든 사람", lyrics }, client);

  assert.equal(prompts.length, 1, "가사를 다시 생성하지 않는다");
  assert.match(prompts[0], /내가 손에 들린 사람은/);
  assert.equal(result.lyrics, lyrics);
  assert.equal(result.title, "손에 든 사람");
  assert.equal(result.styles.length, STYLE_COUNT);
});

test("가사가 비어 있으면 스타일 재생성을 거부한다", async () => {
  await assert.rejects(
    () => generateStylesForLyrics({ direction: "그리움", lyrics: "   " }, { complete: async () => "{}" }),
    (error) => error.status === 400 && error.code === "LLM_LYRICS_REQUIRED",
  );
});

test("연주곡 모드에서 가사 기반 스타일 재생성을 거부한다", async () => {
  await assert.rejects(
    () => generateStylesForLyrics({ direction: "그리움", lyrics: "[Verse]", mode: "instrumental" }, { complete: async () => "{}" }),
    (error) => error.status === 400 && error.code === "LLM_MODE_INVALID",
  );
});

test("요청한 개수만큼 장르가 서로 다른 스타일을 만든다", async () => {
  assert.equal(STYLE_COUNT, 5);
  const result = await generateStylesForLyrics({ direction: "그리움", lyrics: "[Verse]" }, { complete: async () => JSON.stringify(styles) });
  assert.equal(result.styles.length, STYLE_COUNT);
  assert.equal(new Set(result.styles.map((style) => style.genre)).size, STYLE_COUNT, "같은 장르를 두 번 주지 않는다");
});

test("요청한 개수와 다르면 오류가 난다", async () => {
  // Fewer than asked for is just as wrong as more, so the count stays a hard contract.
  const four = { styles: [0, 1, 2, 3].map((index) => ({ genre: `Genre ${index}`, prompt: APPROVED_STYLE })) };
  await assert.rejects(
    () => generateStylesForLyrics({ direction: "그리움", lyrics: "[Verse]" }, { complete: async () => JSON.stringify(four) }),
    (error) => error.code === "LLM_STYLE_COUNT_INVALID",
  );
});

// ---------- provider fallback ----------

function stubComplete(responses, log) {
  return async (system, user) => {
    log.push({ system, user });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next;
  };
}

test("fallback 순서는 Claude CLI, Codex CLI, OpenCode CLI, Ollama 이다", () => {
  assert.deepEqual(LLM_FALLBACK_ORDER, ["claude-cli", "codex-cli", "opencode-cli", "ollama"]);
});

test("Codex CLI는 stdin, 읽기 전용, ephemeral 모드로 실행한다", async () => {
  let call;
  const output = await askCodexCli("system instruction", "user request", {
    model: "test-model",
    spawnImpl: async (command, args, options) => {
      call = { command, args, options };
      return "```json\n{\"ok\":true}\n```";
    },
  });
  assert.equal(call.command, "codex");
  assert.deepEqual(call.args, ["exec", "--ephemeral", "--sandbox", "read-only", "--skip-git-repo-check", "--color", "never", "--model", "test-model", "-"]);
  assert.equal(call.options.stdin, "system instruction\n\nuser request");
  assert.equal(output, '{"ok":true}');
});

function chain(providers, complete) {
  return createChainClient(
    providers.map((provider) => ({ provider, client: { complete: () => complete(provider) } })),
  );
}

test("첫 제공자가 성공하면 나머지는 호출하지 않는다", async () => {
  const asked = [];
  const result = await chain(["first", "second", "third"], (provider) => {
    asked.push(provider);
    return "성공";
  }).complete("system", "user");
  assert.equal(result, "성공");
  assert.deepEqual(asked, ["first"]);
});

test("설정에서 고른 제공자가 fallback 체인보다 먼저 온다", () => {
  const client = createFallbackLlmClient({ provider: "opencode-cli" });
  assert.equal(client.providers[0], "opencode-cli");
  assert.equal(client.providers[1], "claude-cli");
});

test("none 은 fallback 체인만 사용한다", () => {
  const client = createFallbackLlmClient({ provider: "none" });
  assert.equal(client.providers[0], "claude-cli");
  // The chain only holds providers whose client could actually be built, and a CLI provider is
  // skipped when its binary is missing from PATH. Asserting codex-cli by name would make this test
  // fail on any machine without the Codex CLI installed, so check every usable CLI instead.
  for (const provider of LLM_FALLBACK_ORDER) {
    if (!isCliProvider(provider)) continue;
    const installed = isCommandInstalled(CLI_PROVIDERS[provider].command);
    assert.equal(client.providers.includes(provider), installed, `${provider}: installed=${installed}`);
  }
  assert.equal(client.providers.includes("ollama"), false);
});

test("설정에서 고른 제공자가 체인에 이미 있으면 중복하지 않는다", () => {
  const client = createFallbackLlmClient({ provider: "ollama", endpoint: "http://127.0.0.1:11434", model: "qwen2.5:14b" });
  assert.equal(client.providers[0], "ollama");
  assert.equal(client.providers.filter((item) => item === "ollama").length, 1);
});

test("endpoint 와 model 이 없으면 그 제공자는 체인에서 빠진다", () => {
  // Ollama without a model cannot be built, so it must not sit in the chain pretending it can work.
  const client = createFallbackLlmClient({ provider: "ollama", endpoint: "", model: "" });
  assert.equal(client.providers.includes("ollama"), false);
});

test("앞의 두 제공자가 모두 실패하면 세 번째를 쓴다", async () => {
  const asked = [];
  const result = await chain(["first", "second", "third"], (provider) => {
    asked.push(provider);
    if (provider !== "third") throw new Error(`${provider} 실패`);
    return "세 번째 성공";
  }).complete("system", "user");
  assert.equal(result, "세 번째 성공");
  assert.deepEqual(asked, ["first", "second", "third"]);
});

test("전환 순서를 알림 콜백으로 알려 준다", async () => {
  const transitions = [];
  const client = createChainClient(
    ["first", "second", "third"].map((provider) => ({
      provider,
      client: {
        complete: () => {
          if (provider !== "third") throw new Error(`${provider} 실패`);
          return "성공";
        },
      },
    })),
    (change) => transitions.push(`${change.from}->${change.to}`),
  );
  assert.equal(await client.complete("system", "user"), "성공");
  assert.deepEqual(transitions, ["first->second", "second->third"]);
});

test("모두 실패하면 각 제공자의 이유를 함께 알린다", async () => {
  await assert.rejects(
    () => chain(["a", "b"], (provider) => { throw new Error(`${provider} 실패`); }).complete("system", "user"),
    (error) => error.code === "LLM_ALL_PROVIDERS_FAILED" && /a 실패/.test(error.message) && /b 실패/.test(error.message),
  );
});

test("설정이 비어 있는 제공자는 건너뛰고 체인은 계속 살아 있다", () => {
  // Gemini here has no endpoint, model or key, so building its client throws. It must be dropped
  // rather than breaking the chain, because the CLI providers behind it are still usable.
  const client = createFallbackLlmClient({ provider: "gemini", endpoint: "", model: "", apiKey: "" });
  assert.equal(client.providers.includes("gemini"), false);
  assert.equal(client.providers[0], "claude-cli");
});

test("모델에 보내는 지시는 영어로만 작성된다", async () => {
  // Only the title and lyrics are Korean. Prompts themselves stay English so the instructions
  // cannot be misread, whatever the model or the user's language preference is.
  const responses = [JSON.stringify({ title: "밤의 편지", lyrics: "[Verse]\n가사" }), JSON.stringify(styles)];
  const asked = [];
  const client = {
    complete: async (system, user) => {
      asked.push({ system, user });
      return responses.shift();
    }
  };
  await generateLyricsAndStyles({ direction: "늦은 밤 드라이브", mode: "melody" }, client);

  const instructions = asked.filter((item) => !item.user.includes("JSON shape:"));
  for (const item of instructions) {
    assert.equal(/[\uac00-\ud7a3]/.test(item.system), false, "system prompt 에 한글이 있으면 안 된다");
  }
  assert.match(asked[0].system, /Write "title" in natural Korean/);
  assert.match(asked[0].system, /Write "lyrics" in natural Korean/);
});

test("가사는 한국어여야 한다", async () => {
  const responses = [JSON.stringify({ title: "밤의 편지", lyrics: "[Verse]\n창가에 별빛이 내려와" }), JSON.stringify(styles)];
  const client = { complete: async () => responses.shift() };
  const result = await generateLyricsAndStyles({ direction: "늦은 밤", mode: "melody" }, client);
  assert.equal(result.title, "밤의 편지");
  assert.match(result.lyrics, /[가-힣]/);
});

test("스타일 요청도 영어 지시로 나간다", async () => {
  const asked = [];
  const client = {
    complete: async (system, user) => {
      asked.push({ system, user });
      return JSON.stringify(styles);
    }
  };
  await generateStylesForLyrics({ direction: "그리움", title: "손에 든 사람", lyrics: "[Verse]\n가사" }, client);

  assert.equal(/[\uac00-\ud7a3]/.test(asked[0].system), false);
  assert.match(asked[0].user, new RegExp(`Create ${STYLE_COUNT} styles that suit`));
  assert.match(asked[0].user, /Original direction:/);
  assert.match(asked[0].user, /Song title:/);
});

test("스타일 프롬프트가 승인된 형식과 길이를 안내한다", async () => {
  let system = "";
  const client = {
    complete: async (given) => {
      system = given;
      return JSON.stringify(styles);
    }
  };
  await generateStylesForLyrics({ direction: "그리움", lyrics: "[Verse]" }, client);

  assert.match(system, new RegExp(`Aim for about ${TARGET_STYLE_PROMPT_CHARS} characters`));
  assert.match(system, /"prompt" in English/i);
  assert.match(system, new RegExp(`Put exactly ${STYLE_COUNT} styles`));
  assert.match(system, /never give the same genre twice/);
  for (const label of ["Style:", "Vocals are", "Tempo", "Mood:"]) {
    assert.ok(system.includes(label), `system prompt 에 ${label} 안내가 없음`);
  }
  // The prompt whose songs have the vocals the user likes is the reference the model is shown.
  assert.ok(system.includes(REFERENCE_STYLE), "기준 예시 문장이 안내에 포함되어야 한다");
  for (const extra of STYLE_FORMAT_EXTRA_EXAMPLES) assert.ok(system.includes(extra), "추가 예시도 안내에 포함되어야 한다");
  // The voice is a raw, soulful, intimate human singer, the arrangement sparse, the mood deep - and no word
  // is banned: the prompts the user likes themselves say "breathy", "whispered" and "close-mic'd".
  assert.match(system, /raw, soulful, intimate and emotionally honest/);
  assert.match(system, /sparse and organic/);
  assert.match(system, /introspective or philosophical/);
  assert.match(system, /slow around 60-70 BPM/);
  assert.doesNotMatch(system, /never use the words/i);
  // Genre stays free: nothing restricts the alternatives to a list of genres.
  assert.match(system, /choose the genre yourself/);
});

test("기준 예시는 승인된 네 절 형식이고 길이 안내가 실제 길이와 같다", () => {
  assert.ok(REFERENCE_STYLE.startsWith("Style: "));
  for (const label of ["Vocals are", "Tempo", "Mood:"]) assert.ok(REFERENCE_STYLE.includes(label));
  assert.ok(REFERENCE_STYLE.length <= MAX_STYLE_PROMPT_CHARS);
  assert.equal(REFERENCE_STYLE.split(/,\s*(?=Vocals are|Tempo|Mood:)/).length, 4);
});

test("영어·일본어 트랙은 어떤 장르 앞의 Korean도 지운다", () => {
  assert.equal(
    neutralizeStyleLanguage("Style: Korean city pop soft rock with warm nostalgic male vocals, Clean guitar", "en"),
    "Style: city pop soft rock with warm nostalgic male vocals, Clean guitar",
  );
  assert.equal(neutralizeStyleLanguage("Style: Korean soul ballad with warm, expressive vocals", "ja"), "Style: soul ballad with warm, expressive vocals");
  // A bare mention that is not followed by a genre still must not leave the nationality in.
  assert.equal(neutralizeStyleLanguage("orchestral pop for Koreans", "en").includes("Korean"), false);
});

test("코드펜스와 뒤에 붙은 설명이 있어도 JSON을 읽는다", async () => {
  // claude -p often answers with a fenced block and then adds a sentence, which used to be parsed
  // as one broken object and surface as a style count error.
  const messy = "```json\n" + JSON.stringify(styles) + "\n```\n\n위 스타일이 요청하신 방향에 가장 잘 맞습니다.";
  const result = await generateStylesForLyrics({ direction: "그리움", lyrics: "[Verse]" }, { complete: async () => messy });
  assert.equal(result.styles.length, STYLE_COUNT);
  assert.equal(result.styles[0].genre, "Acoustic Folk");
});

test("설명이 앞에 붙어 있어도 JSON을 읽는다", async () => {
  const prefixed = "Here is the style:\n```\n" + JSON.stringify(styles) + "\n```";
  const result = await generateStylesForLyrics({ direction: "그리움", lyrics: "[Verse]" }, { complete: async () => prefixed });
  assert.equal(result.styles.length, STYLE_COUNT);
});

test("기준보다 조금 긴 프롬프트는 그대로 받아들인다", async () => {
  // The user said a little over the sample length is fine, only a runaway prompt is a problem.
  const slightlyLong = `${APPROVED_STYLE} ${"A touch more detail about the voice and the arrangement. ".repeat(6).trim()}`;
  assert.ok(slightlyLong.length > TARGET_STYLE_PROMPT_CHARS);
  assert.ok(slightlyLong.length <= MAX_STYLE_PROMPT_CHARS);

  let calls = 0;
  const client = { complete: async () => { calls += 1; return JSON.stringify(styleSet(slightlyLong, ["Acoustic Folk", "Jazz Pop", "City Pop", "Lo-fi R&B", "Indie Rock"])); } };
  const result = await generateStylesForLyrics({ direction: "그리움", lyrics: "[Verse]" }, client);

  assert.equal(calls, 1, "재시도하지 않는다");
  assert.equal(result.styles[0].prompt, slightlyLong, "문장을 함부로 자르지 않는다");
});

test("실제로 지나치게 긴 프롬프트만 잘라서라도 막지 않는다", async () => {
  const runaway = `${APPROVED_STYLE} ${"and then some extra production notes. ".repeat(30)}`;
  assert.ok(runaway.length > MAX_STYLE_PROMPT_CHARS);
  const asked = [];
  const client = {
    complete: async (system, user) => {
      asked.push(user);
      return JSON.stringify(styleSet(runaway, ["Acoustic Folk", "Jazz Pop", "City Pop", "Lo-fi R&B", "Indie Rock"]));
    }
  };

  const result = await generateStylesForLyrics({ direction: "그리움", lyrics: "[Verse]" }, client);

  assert.ok(asked.length >= 2, "재시도한다");
  // The first retry corrects the shape; a later one reports the measured length.
  assert.match(asked[1], /Your previous answer was rejected/);
  assert.match(asked.at(-1), /\d+ characters, over the \d+ limit/);
  // The reported length is the trimmed prompt the module measured, so compare against that.
  assert.ok(asked.at(-1).includes(String(runaway.trim().length)), "실제 길이가 안내에 포함되어야 한다");
  assert.equal(result.styles.length, STYLE_COUNT);
  for (const style of result.styles) {
    assert.ok(style.prompt.length <= MAX_STYLE_PROMPT_CHARS, `잘린 뒤 길이 ${style.prompt.length}`);
    assert.ok(style.prompt.endsWith("."), "문장이 중간에 잘리지 않도록 마침표로 끝난다");
  }
});

test("재시도 횟수는 상한이 있다", async () => {
  let calls = 0;
  const client = {
    complete: async () => {
      calls += 1;
      return JSON.stringify(styleSet(`${APPROVED_STYLE} ${"padding ".repeat(160)}`, ["G1", "G2", "G3", "G4", "G5"]));
    }
  };
  const result = await generateStylesForLyrics({ direction: "그리움", lyrics: "[Verse]" }, client);
  assert.ok(calls >= 2 && calls <= 3, `호출 ${calls}번은 상한을 넘지 않아야 한다`);
  assert.equal(result.styles.length, STYLE_COUNT);
});

test("이미 한도 안인 프롬프트는 그대로 둔다", async () => {
  const client = { complete: async () => JSON.stringify(styles) };
  const result = await generateStylesForLyrics({ direction: "그리움", lyrics: "[Verse]" }, client);
  assert.equal(result.styles[0].prompt, APPROVED_STYLE);
});

test("잘못된 첫 응답은 재시도로 복구된다", async () => {
  const responses = [JSON.stringify({ styles: [] }), JSON.stringify(styles)];
  let calls = 0;
  const client = {
    complete: async () => {
      calls += 1;
      return responses.shift();
    }
  };
  const result = await generateStylesForLyrics({ direction: "그리움", lyrics: "[Verse]" }, client);
  assert.equal(calls, 2);
  assert.equal(result.styles.length, STYLE_COUNT);
});

test("응답을 전혀 읽을 수 없으면 모델의 실패를 그대로 알린다", async () => {
  let calls = 0;
  const client = {
    complete: async () => {
      calls += 1;
      return "죄송하지만 도와드릴 수 없습니다.";
    }
  };
  await assert.rejects(
    () => generateStylesForLyrics({ direction: "그리움", lyrics: "[Verse]" }, client),
    (error) => error.code === "LLM_RESPONSE_NOT_JSON",
  );
  assert.ok(calls >= 2, "재시도한다");
});

test("장르나 프롬프트가 비어 있으면 오류로 알린다", async () => {
  const incomplete = styleSet("", STYLE_GENRES);
  await assert.rejects(
    () => generateStylesForLyrics({ direction: "그리움", lyrics: "[Verse]" }, { complete: async () => JSON.stringify(incomplete) }),
    (error) => error.code === "LLM_STYLE_FIELD_MISSING",
  );
});

// ---------- random topic and translation ----------

test("영어로 번역하면 섹션 태그를 그대로 유지한다", async () => {
  const client = { complete: async () => JSON.stringify({ title: "4 AM", lyrics: "[Verse 1]\nRain falls\n\n[Chorus]\nNo sleep" }) };
  const result = await translateLyrics({ title: "새벽 4시", lyrics: "[Verse 1]\n창밖에 비\n\n[Chorus]\n잠이 안 온다", language: "en" }, client);
  assert.equal(result.language, "en");
  assert.equal(result.title, "4 AM");
  assert.match(result.lyrics, /\[Verse 1\]/);
  assert.match(result.lyrics, /\[Chorus\]/);
});

test("일본어로 번역하면 한글이 남아 있으면 거절한다", async () => {
  const client = { complete: async () => JSON.stringify({ title: "창", lyrics: "[Verse 1]\n아직 한국어" }) };
  await assert.rejects(
    () => translateLyrics({ title: "창", lyrics: "[Verse]", language: "ja" }, client),
    (error) => error.code === "LLM_TRANSLATION_NOT_TRANSLATED",
  );
});

test("중국어로 번역하면 간체 한자로 받고 섹션 태그를 유지한다", async () => {
  const seen = [];
  const client = { complete: async (system, user) => { seen.push(user); return JSON.stringify({ title: "雨夜", lyrics: "[Verse 1]\n窗外下着雨\n\n[Chorus]\n还没睡着的夜晚" }); } };
  const result = await translateLyrics({ title: "비 오는 밤", lyrics: "[Verse 1]\n창밖에 비가 온다\n\n[Chorus]\n잠들지 못한 밤", language: "zh" }, client);

  assert.equal(result.language, "zh");
  assert.ok(result.lyrics.startsWith("[Verse 1]") && result.lyrics.includes("[Chorus]"));
  assert.match(seen[0], /Simplified Chinese \(Mandarin\)/);
});

test("중국어 번역에 가나나 한글이 섞이면 거절한다", async () => {
  const kana = { complete: async () => JSON.stringify({ title: "雨", lyrics: "[Verse 1]\n窓の外は雨" }) };
  await assert.rejects(
    () => translateLyrics({ title: "비", lyrics: "[Verse]", language: "zh" }, kana),
    (error) => error.code === "LLM_TRANSLATION_NOT_TRANSLATED",
  );
  const hangul = { complete: async () => JSON.stringify({ title: "雨", lyrics: "[Verse 1]\n窗外 아직 한국어" }) };
  await assert.rejects(
    () => translateLyrics({ title: "비", lyrics: "[Verse]", language: "zh" }, hangul),
    (error) => error.code === "LLM_TRANSLATION_NOT_TRANSLATED",
  );
});

test("번역 언어가 영어·일본어·중국어가 아니면 거절한다", async () => {
  await assert.rejects(
    () => translateLyrics({ title: "창", lyrics: "[Verse]", language: "fr" }, { complete: async () => "{}" }),
    (error) => error.code === "LLM_TRANSLATION_LANGUAGE_INVALID",
  );
});

test("번역 지시문은 영어로만, 원문 가사는 그대로 보낸다", async () => {
  const seen = [];
  await translateLyrics({ title: "새벽", lyrics: "[Verse 1]\n창밖에 비", language: "en" }, {
    complete: async (system, user) => { seen.push({ system, user }); return JSON.stringify({ title: "Dawn", lyrics: "[Verse 1]\nRain" }); },
  });
  assert.equal(/[가-힣]/.test(seen[0].system), false);
  assert.match(seen[0].user, /into English/);
  // The Korean source has to reach the model, so only the instructions are English.
  assert.match(seen[0].user, /창밖에 비/);
});

test("번역 스타일은 언어 이름만 지우고 음악 설명은 그대로 둔다", () => {
  const prompt = "Style: Korean acoustic ballad with warm vocals, Vocals are intimate, Tempo slow, Mood: nostalgic";
  const neutral = neutralizeStyleLanguage(prompt, "en");
  assert.equal(neutral.includes("Korean"), false);
  assert.ok(neutral.includes("acoustic ballad"));
  assert.ok(neutral.includes("Vocals are intimate"));
  assert.equal(neutralizeStyleLanguage(prompt, "ko"), prompt);
});

test("라벨만 다른 스타일 문구도 같은 형식으로 고친다", () => {
  assert.match(normalizeStyleLabels("Style: Jazz, Vocals: soft, Tempo: 90 BPM, Mood: warm"), /Vocals are soft, Tempo 90 BPM/);
  assert.match(normalizeStyleLabels("Style: Jazz, Vocal: soft, Tempo: 90"), /Vocals are soft, Tempo 90/);
});

// ---------- instrumental styles carry no vocals; translations keep no Hangul ----------

const VOCAL_PROMPT = "Style: acoustic indie pop duet ballad, Vocals are male and female, soft, Tempo slow, Mood: warm";
const CLEAN_PROMPT = "Style: minimal ambient piano piece with solo felt piano, Felt piano carries the melody over soft pads, Tempo slow, Mood: warm";

/** Five of the same prompt, so a test can vary how many of them name vocals. */
function instrumentalSet(prompt) {
  return styleSet(prompt, ["Ambient", "Ambient", "Ambient", "Ambient", "Ambient"]).styles.map((style) => ({ ...style, name: `Felt ${style.id}` }));
}

const VOCAL_STYLE = { styles: instrumentalSet(VOCAL_PROMPT) };
const CLEAN_STYLE = { styles: instrumentalSet(CLEAN_PROMPT) };

function instrumentalClient(styleAnswers) {
  const seen = [];
  return {
    seen,
    async complete(system, user) {
      seen.push(user);
      if (user.includes("Design an instrumental piece")) {
        return JSON.stringify({ title: "새벽비", instrumentalPrompt: "Felt piano and soft pads" });
      }
      return JSON.stringify(styleAnswers.shift());
    },
  };
}

test("연주곡 스타일에 보컬 표현이 있으면 거절하고 다시 만든다", async () => {
  const client = instrumentalClient([VOCAL_STYLE, CLEAN_STYLE]);
  const result = await generateLyricsAndStyles({ direction: "듀엣이 부르는 겨울 노래", mode: "instrumental" }, client);

  assert.equal(/vocal|voice|singer|male|female|duet/i.test(result.styles[0].prompt), false, "the accepted style never names vocals");
  assert.equal(client.seen.filter((user) => user.includes(`Create ${STYLE_COUNT} styles`)).length, 2);
});

test("보컬 스타일 일부만 거르고 남은 것은 그대로 쓴다", async () => {
  // Dropping every style because one slipped would waste an otherwise fine answer, so the survivors
  // are kept without asking the model again.
  const mixed = { styles: [...instrumentalSet(VOCAL_PROMPT).slice(0, 2), ...instrumentalSet(CLEAN_PROMPT).slice(2)] };
  const client = instrumentalClient([mixed]);
  const result = await generateLyricsAndStyles({ direction: "듀엣이 부르는 겨울 노래", mode: "instrumental" }, client);

  assert.equal(result.styles.length, 3, "보컬을 말한 두 개만 빠진다");
  assert.ok(result.styles.every((style) => !/vocal|voice|singer|male|female|duet/i.test(style.prompt)));
  assert.equal(client.seen.filter((user) => user.includes(`Create ${STYLE_COUNT} styles`)).length, 1, "다시 요청하지 않는다");
});

test("연주곡 스타일 요청은 보컬 항목 없이 악기만 쓰게 하고 방향 속 가수 표현은 무시하게 한다", async () => {
  const client = instrumentalClient([CLEAN_STYLE]);
  const systems = [];
  const wrapped = { complete: (system, user) => { systems.push(system); return client.complete(system, user); } };
  await generateLyricsAndStyles({ direction: "남녀 듀엣 보컬의 노래", mode: "instrumental" }, wrapped);

  const styleSystem = systems.find((system) => system.includes("instrumental pieces"));
  assert.ok(styleSystem, "an instrumental-specific style prompt is used");
  assert.equal(styleSystem.includes("Vocals are"), false, "no vocal clause in the format");
  assert.match(styleSystem, /Never write the words vocal/);
  assert.ok(client.seen.some((user) => user.includes("Ignore every singer and vocal detail")));
});

test("Vocals are absent 같은 부정 표현도 악기만 스타일에서는 거절한다", async () => {
  const absent = { styles: instrumentalSet("Style: ambient piano, Vocals are absent, Tempo slow, Mood: warm") };
  const noSinging = { styles: instrumentalSet("Style: ambient piano with no singing, Tempo slow, Mood: warm") };
  const client = instrumentalClient([absent, noSinging, CLEAN_STYLE]);
  const result = await generateLyricsAndStyles({ direction: "비 오는 창가", mode: "instrumental" }, client);

  assert.equal(result.styles[0].prompt, CLEAN_STYLE.styles[0].prompt);
  assert.equal(client.seen.filter((user) => user.includes(`Create ${STYLE_COUNT} styles`)).length, 3);
});

test("연주곡 스타일이 계속 보컬을 말하면 오류로 알린다", async () => {
  const client = instrumentalClient([VOCAL_STYLE, VOCAL_STYLE, VOCAL_STYLE]);
  await assert.rejects(
    () => generateLyricsAndStyles({ direction: "듀엣", mode: "instrumental" }, client),
    (error) => error.code === "LLM_STYLE_HAS_VOCALS",
  );
});

test("보컬 곡 스타일의 보컬 표현은 그대로 둔다", async () => {
  const client = { complete: async (system, user) => (user.includes("Write finished") ? JSON.stringify({ title: "제목", lyrics: "[Verse]\n가사" }) : JSON.stringify(VOCAL_STYLE)) };
  const result = await generateLyricsAndStyles({ direction: "듀엣", mode: "melody" }, client);
  assert.match(result.styles[0].prompt, /male and female/);
});

test("번역에 한글이 섞여 있으면 다시 요청해서 고친다", async () => {
  const answers = [
    { title: "それでも", lyrics: "[Verse]\n今日は 운勢も そうだった" },
    { title: "それでも", lyrics: "[Verse]\n今日は 運勢も そうだった" },
  ];
  let calls = 0;
  const client = { complete: async () => JSON.stringify(answers[calls++]) };
  const result = await translateLyrics({ title: "그래도", lyrics: "[Verse]\n오늘도 그랬다", language: "ja" }, client);

  assert.equal(calls, 2);
  assert.equal(/[가-힣]/.test(result.lyrics), false);
});

test("두 번 다 한글이 남으면 그 언어를 포기한다", async () => {
  const client = { complete: async () => JSON.stringify({ title: "Title", lyrics: "[Verse]\nhello 안녕" }) };
  await assert.rejects(
    () => translateLyrics({ title: "제목", lyrics: "[Verse]\n안녕", language: "en" }, client),
    /한글이 남아/,
  );
});

test("섹션 태그 안의 글자는 한글 검사에서 뺀다", async () => {
  const client = { complete: async () => JSON.stringify({ title: "Title", lyrics: "[Verse 1]\nhello there" }) };
  const result = await translateLyrics({ title: "제목", lyrics: "[Verse 1]\n안녕", language: "en" }, client);
  assert.equal(result.lyrics, "[Verse 1]\nhello there");
});

// ---------- which provider answered, and the instrumental style format ----------

test("체인은 실제로 답한 제공자를 알려 준다", async () => {
  const used = [];
  const failing = { provider: "claude-cli", client: { complete: async () => { throw new Error("한도 초과"); } } };
  const working = { provider: "codex-cli", client: { complete: async () => "답" } };
  const client = createChainClient([failing, working], undefined, (info) => used.push(info.provider));

  assert.equal(await client.complete("s", "u"), "답");
  assert.deepEqual(used, ["codex-cli"], "실패한 제공자가 아니라 성공한 제공자");
});

test("연주곡 스타일은 라벨 없는 한 줄 태그이고 예시가 안내에 들어간다", async () => {
  let system = "";
  const client = {
    complete: async (given) => {
      if (/instrumental pieces/.test(given)) system = given;
      return JSON.stringify({ styles: instrumentalSet("Jazz ballad, slow unhurried tempo, warm piano sound, upright bass, soft brushed drums, gentle acoustic guitar") });
    },
  };
  await generateLyricsAndStyles({ direction: "비 오는 밤", mode: "instrumental" }, {
    complete: async (given, user) => {
      if (user.includes("Design an instrumental piece")) return JSON.stringify({ title: "비 오는 밤", instrumentalPrompt: "Warm jazz trio" });
      return client.complete(given, user);
    },
  });

  assert.ok(system.includes(INSTRUMENTAL_STYLE_EXAMPLE_FOR_TEST), "사용자의 예시가 기준으로 들어간다");
  assert.match(system, /ONE line of comma separated tags/);
  assert.match(system, /no labels \(no "Style:"/i);
  assert.match(system, /A slow pace is welcome/);
  assert.doesNotMatch(system, /85 and 130 BPM/, "이전의 템포 강제 규칙은 없다");
  assert.match(system, /never lock one pattern for the whole piece/, "한 가지 반주 패턴을 끝까지 반복하지 않게 한다");
});

test("번역 결과가 비어 있으면 다시 요청하고, 계속 비어 있으면 비어 있다는 오류로 알린다", async () => {
  let calls = 0;
  const answers = [{ title: "雨", lyrics: "" }, { title: "雨", lyrics: "[Verse 1]\n窗外下着雨" }];
  const recovers = { complete: async (system, user) => { calls += 1; return JSON.stringify(answers[Math.min(calls - 1, answers.length - 1)] ); } };
  const result = await translateLyrics({ title: "비", lyrics: "[Verse 1]\n창밖에 비", language: "zh" }, recovers);
  assert.equal(calls, 2);
  assert.ok(result.lyrics.includes("窗外"));

  const prompts = [];
  const alwaysEmpty = { complete: async (system, user) => { prompts.push(user); return JSON.stringify({ title: "雨", lyrics: "" }); } };
  await assert.rejects(
    () => translateLyrics({ title: "비", lyrics: "[Verse 1]\n창밖에 비", language: "zh" }, alwaysEmpty),
    (error) => error.code === "LLM_TRANSLATION_EMPTY",
  );
  assert.equal(prompts.length, 3, "세 번까지 시도한다");
  assert.match(prompts[1], /previous answer had no lyrics/, "비어 있었다고 알려 주고 다시 요청한다");
});

test("번역을 거절하는 설명문이 와도 다시 요청하고, 번역 프롬프트는 가사가 창작물임을 밝힌다", async () => {
  const systems = [];
  const users = [];
  let calls = 0;
  const client = {
    complete: async (system, user) => {
      calls += 1;
      systems.push(system);
      users.push(user);
      if (calls === 1) return "I can't translate the full lyrics. They're copyrighted, so a translation would reproduce the song.";
      return JSON.stringify({ title: "雨", lyrics: "[Verse 1]\n窗外下着雨" });
    },
  };
  const result = await translateLyrics({ title: "비", lyrics: "[Verse 1]\n창밖에 비", language: "zh" }, client);

  assert.equal(calls, 2, "거절 뒤 한 번 더 요청한다");
  assert.ok(result.lyrics.includes("窗外"));
  assert.match(systems[0], /original work written for the user's own project/);
  assert.match(users[1], /not the JSON object/, "두 번째 요청에는 JSON으로만 답하라고 다시 알린다");

  const alwaysRefuses = { complete: async () => "I can't translate these lyrics." };
  await assert.rejects(
    () => translateLyrics({ title: "비", lyrics: "[Verse 1]\n창밖에 비", language: "zh" }, alwaysRefuses),
    (error) => error.code === "LLM_RESPONSE_NOT_JSON",
  );
});

// ---------- a fixed genre and one style ----------

test("장르가 정해지면 그 장르로 스타일 하나만 만들게 한다", async () => {
  const systems = [];
  const users = [];
  const one = { styles: [{ id: "style-1", genre: "Soul Ballad", name: "Quiet Soul", prompt: APPROVED_STYLE }] };
  const client = {
    complete: async (system, user) => {
      if (user.includes("Write finished, high quality Korean lyrics")) return JSON.stringify({ title: "새벽", lyrics: "[Verse 1]\n창밖에 비가 온다" });
      systems.push(system);
      users.push(user);
      return JSON.stringify(one);
    },
  };
  const result = await generateLyricsAndStyles({ direction: "가을 이별 노래", mode: "melody", genre: "soul ballad", styleCount: 1 }, client);

  assert.equal(result.styles.length, 1);
  assert.match(systems[0], /Put exactly 1 style in "styles"\. The genre is fixed: soul ballad\./);
  assert.doesNotMatch(systems[0], /never give the same genre twice/, "후보끼리 장르가 달라야 한다는 규칙은 빠진다");
  assert.match(users[0], /Create 1 style that suit/);
  assert.match(users[0], /The genre is soul ballad\./);
  assert.match(users[0], /exactly 1 of them/);
});

test("장르가 정해지면 가사 요청에도 장르를 알려 준다", async () => {
  const lyricUsers = [];
  const one = { styles: [{ id: "style-1", genre: "Flamenco", name: "Flamenco", prompt: APPROVED_STYLE }] };
  const client = {
    complete: async (system, user) => {
      if (user.includes("Write finished, high quality Korean lyrics")) {
        lyricUsers.push(user);
        return JSON.stringify({ title: "새벽", lyrics: "[Verse 1]\n창밖에 비가 온다" });
      }
      return JSON.stringify(one);
    },
  };
  await generateLyricsAndStyles({ direction: "가을 이별 노래", mode: "melody", genre: "flamenco guitar", styleCount: 1 }, client);
  await generateLyricsAndStyles({ direction: "가을 이별 노래", mode: "melody", styleCount: 5 }, { complete: async (system, user) => (user.includes("Write finished") ? (lyricUsers.push(user), JSON.stringify({ title: "새벽", lyrics: "[Verse 1]\n창밖에 비가 온다" })) : JSON.stringify(styles)) });

  assert.match(lyricUsers[0], /The genre is flamenco guitar\. Let the imagery, wording and rhythm of the lyrics suit this genre\./);
  assert.doesNotMatch(lyricUsers[1], /The genre is/, "장르가 없으면 가사 요청에 장르 줄을 넣지 않는다");
});

test("장르를 정하지 않으면 예전처럼 후보 5개를 요청한다", async () => {
  let system = "";
  const client = {
    complete: async (given, user) => {
      if (user.includes("Write finished, high quality Korean lyrics")) return JSON.stringify({ title: "새벽", lyrics: "[Verse 1]\n창밖에 비가 온다" });
      system = given;
      return JSON.stringify(styles);
    },
  };
  const result = await generateLyricsAndStyles({ direction: "가을 이별 노래", mode: "melody" }, client);
  assert.equal(result.styles.length, STYLE_COUNT);
  assert.match(system, new RegExp(`Put exactly ${STYLE_COUNT} styles`));
  assert.match(system, /never give the same genre twice/);
});

test("연주곡도 정해진 장르로 스타일 하나를 만든다", async () => {
  const calls = [];
  const client = {
    complete: async (system, user) => {
      calls.push({ system, user });
      if (user.includes("Design an instrumental piece")) return JSON.stringify({ title: "비 오는 밤", instrumentalPrompt: "Warm jazz trio" });
      return JSON.stringify({ styles: [{ id: "style-1", genre: "Bossa Nova", name: "Sunlit", prompt: "Bossa nova, relaxed swaying tempo, nylon guitar, soft piano, upright bass, brushed drums" }] });
    },
  };
  const result = await generateLyricsAndStyles({ direction: "비 오는 밤", mode: "instrumental", genre: "bossa nova", styleCount: 1 }, client);
  assert.equal(result.styles.length, 1);
  assert.match(calls[0].user, /The genre is bossa nova\./, "구성을 짤 때도 장르를 알려 준다");
  assert.match(calls[1].system, /The genre is fixed: bossa nova\./);
});

// ---------- writing the items of an instruction list ----------

function itemsClient(answers) {
  const asked = [];
  let index = 0;
  return {
    asked,
    complete: async (system, user) => {
      asked.push({ system, user });
      const answer = answers[Math.min(index, answers.length - 1)];
      index += 1;
      return typeof answer === "string" ? answer : JSON.stringify({ items: answer(user) });
    },
  };
}

test("목록 항목은 요청한 개수만큼, 요청 문구를 따라 만든다", async () => {
  const client = itemsClient([() => ["가을 저녁의 이별", "낙엽 길을 걷는 혼자", "첫서리 내린 아침의 안부"]]);
  const result = await generateInstructionItems({ kind: "style", text: "가을에 어울리는 감성적인 노래", count: 3 }, client);

  assert.deepEqual(result.items, ["가을 저녁의 이별", "낙엽 길을 걷는 혼자", "첫서리 내린 아침의 안부"]);
  assert.equal(result.shortBy, 0);
  assert.match(client.asked[0].user, /Write 3 items: /);
  assert.match(client.asked[0].user, /JSON shape: \{"items"/, "JSON 형식은 사용자 프롬프트에도 넣는다");
  assert.match(client.asked[0].user, /Every item is Korean/);
  assert.match(client.asked[0].user, /가을에 어울리는 감성적인 노래/);
  assert.match(client.asked[0].system, /Every item is Korean/);
});

test("요청 문구가 없으면 모델이 알아서 다양하게 만들게 한다", async () => {
  const client = itemsClient([() => ["soul ballad", "bossa nova"]]);
  await generateInstructionItems({ kind: "genre", text: "", count: 2 }, client);
  assert.match(client.asked[0].user, /There is no request: choose a varied set yourself/);
  assert.match(client.asked[0].system, /Every item is English/);
});

test("많은 항목은 30개씩 나눠 요청하고 이미 만든 것은 반복하지 않게 알려 준다", async () => {
  let made = 0;
  const batch = (user) => {
    const n = Number(/Write (\d+) items/.exec(user)[1]);
    return Array.from({ length: n }, () => `scene number ${(made += 1)}`);
  };
  const client = itemsClient([batch]);
  const result = await generateInstructionItems({ kind: "album", text: "", count: 70 }, client);

  assert.equal(result.items.length, 70);
  assert.equal(client.asked.length, 3, "30 + 30 + 10");
  assert.match(client.asked[0].user, /Write 30 items/);
  assert.match(client.asked[2].user, /Write 10 items/);
  assert.match(client.asked[1].user, /Already written, do not repeat: scene number 1 \|/);
});

test("번호·따옴표·불릿을 지우고 같은 항목은 한 번만 남긴다", async () => {
  const client = itemsClient([() => ["1. \"soul ballad\"", "- Soul Ballad", "* bossa nova", "  ", "x"]]);
  const result = await generateInstructionItems({ kind: "genre", text: "", count: 5 }, client);
  assert.deepEqual(result.items, ["soul ballad", "bossa nova"]);
  assert.equal(result.shortBy, 3, "모자라면 모자란 수를 알려 준다");
});

test("앨범 화풍에서는 글자에 기대는 화풍을 버린다", async () => {
  const client = itemsClient([() => ["retro travel poster with bold typography", "thick oil painting", "comic book panel", "ink wash painting"]]);
  const result = await generateInstructionItems({ kind: "album", text: "", count: 4 }, client);
  assert.deepEqual(result.items, ["thick oil painting", "ink wash painting"]);
});

test("JSON이 아닌 답이 와도 다시 요청하고, 끝내 못 만들면 오류로 알린다", async () => {
  const recovers = itemsClient(["I can't help with that.", () => ["허스키한 여성 보컬"]]);
  const result = await generateInstructionItems({ kind: "vocal", text: "", count: 1 }, recovers);
  assert.deepEqual(result.items, ["허스키한 여성 보컬"]);
  assert.equal(recovers.asked.length, 2);

  await assert.rejects(
    () => generateInstructionItems({ kind: "vocal", text: "", count: 1 }, itemsClient(["거절합니다"])),
    (error) => error.code === "LLM_RESPONSE_NOT_JSON",
  );
});

test("알 수 없는 목록 종류는 거절한다", async () => {
  await assert.rejects(
    () => generateInstructionItems({ kind: "weather", text: "", count: 3 }, itemsClient([() => []])),
    (error) => error.code === "LLM_INSTRUCTION_KIND_INVALID",
  );
});
