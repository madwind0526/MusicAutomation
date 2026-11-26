import { SongYueError } from "../songyue/errors.mjs";
import { readInstrumentalLyric } from "../songyue/request.mjs";
import { CLI_PROVIDERS, isCliProvider, isCommandInstalled } from "./llm-cli.mjs";

const DEFAULT_ENDPOINTS = {
  anthropic: "https://api.anthropic.com/v1/messages",
  openai: "https://api.openai.com/v1/responses",
  gemini: "https://generativelanguage.googleapis.com/v1beta",
  ollama: "http://127.0.0.1:11434"
};

// Every failure in this module is a setup, request, or model-output problem the user can see and
// fix. They are raised as SongYueError so toPublicError passes the message through instead of
// masking it as an unknown error.
function llmError(message, { code = "LLM_ERROR", status = 400 } = {}) {
  return new SongYueError(message, { code, status });
}

// The user approved a 355-character style prompt as the reference, and said a little over is fine
// while a runaway prompt is not. So there are two numbers: a target the prompt asks for, and a
// generous hard cap that only trips on a prompt that is genuinely out of hand.
export const TARGET_STYLE_PROMPT_CHARS = 550;
// SongYUE2 takes up to 4000 characters of style, so this is only a guard against a runaway answer.
export const MAX_STYLE_PROMPT_CHARS = 1200;

// Total model calls allowed for one style, including the retry that feeds back the measured length.
const MAX_STYLE_ATTEMPTS = 3;

// Pulls the first complete {...} block out of a model answer. Models routinely wrap JSON in a
// ```json fence and then add a sentence of commentary, so the first brace and the last brace of the
// whole answer are not a safe pair. Walking the string and tracking string literals avoids grabbing
// a brace that only appears inside the model's prose.
function extractJsonObject(text) {
  const candidates = [];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== "{") continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let j = i; j < text.length; j += 1) {
      const ch = text[j];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          candidates.push(text.slice(i, j + 1));
          break;
        }
      }
    }
    if (candidates.length >= 3) break;
  }
  return candidates;
}
function parseJsonObject(text) {
  const raw = String(text ?? "").trim();
  const attempts = [raw, ...extractJsonObject(raw)];
  for (const attempt of attempts) {
    try {
      const parsed = JSON.parse(attempt);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {
      // try the next candidate
    }
  }
  throw llmError("LLM 응답에서 JSON 객체를 찾지 못했습니다.", { code: "LLM_RESPONSE_NOT_JSON", status: 502 });
}

async function parseFailure(response, provider) {
  const body = await response.text().catch(() => "");
  throw llmError(`${provider} LLM 호출에 실패했습니다 (${response.status}): ${body.slice(0, 200)}`, {
    code: "LLM_UPSTREAM_ERROR",
    status: 502,
    details: { upstreamStatus: response.status }
  });
}

export function createLlmClient(config, fetchImpl = globalThis.fetch) {
  const provider = config?.provider ?? "none";
  const model = config?.model;

  // CLI providers borrow the credentials of the CLI the user is already signed in to, so they
  // need neither an endpoint nor an API key.
  if (isCliProvider(provider)) {
    if (!isCommandInstalled(CLI_PROVIDERS[provider].command)) {
      throw llmError(`${CLI_PROVIDERS[provider].command} 명령을 찾을 수 없습니다. CLI를 설치한 뒤 다시 시도해 주세요.`, {
        code: "LLM_CLI_MISSING",
        status: 400,
      });
    }
    const cli = CLI_PROVIDERS[provider];
    return {
      provider,
      complete(systemPrompt, userPrompt) {
        return cli.ask(systemPrompt, userPrompt, { model });
      },
      // Only the CLIs that can open picture files offer this; the chain skips the ones that do not.
      ...(cli.askWithImages ? { completeWithImages: (systemPrompt, userPrompt, options) => cli.askWithImages(systemPrompt, userPrompt, { model, ...options }) } : {}),
    };
  }

  const endpoint = config?.endpoint || DEFAULT_ENDPOINTS[provider];
  const apiKey = config?.apiKey;

  if (provider === "none") throw llmError("설정에서 LLM 제공업체를 선택해 주세요.", { code: "LLM_PROVIDER_MISSING", status: 400 });
  if (!endpoint || !model) throw llmError("LLM 연결 주소와 모델을 설정해 주세요.", { code: "LLM_ENDPOINT_MISSING", status: 400 });
  if (provider !== "ollama" && !apiKey) throw llmError("선택한 LLM의 API 키를 설정해 주세요.", { code: "LLM_API_KEY_MISSING", status: 400 });

  return {
    provider,
    async complete(systemPrompt, userPrompt) {
      let url = endpoint;
      let headers = { "Content-Type": "application/json" };
      let body;

      if (provider === "anthropic") {
        headers = { ...headers, "x-api-key": apiKey, "anthropic-version": "2023-06-01" };
        body = { model, max_tokens: 4096, system: systemPrompt, messages: [{ role: "user", content: userPrompt }] };
      } else if (provider === "openai") {
        headers = { ...headers, Authorization: `Bearer ${apiKey}` };
        body = { model, store: false, instructions: systemPrompt, input: userPrompt };
      } else if (provider === "gemini") {
        url = `${endpoint.replace(/\/$/, "")}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
        body = {
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: "user", parts: [{ text: userPrompt }] }],
          generationConfig: { responseMimeType: "application/json" }
        };
      } else if (provider === "ollama") {
        url = new URL("/api/chat", endpoint).toString();
        body = {
          model,
          stream: false,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt }
          ],
          options: { num_ctx: 8192 },
          keep_alive: "30m"
        };
      } else {
        throw llmError("지원하지 않는 LLM 제공업체입니다.", { code: "LLM_PROVIDER_UNSUPPORTED", status: 400 });
      }

      const response = await fetchImpl(url, { method: "POST", headers, body: JSON.stringify(body) });
      if (!response.ok) await parseFailure(response, provider);
      const payload = await response.json();
      if (provider === "anthropic") return (payload.content ?? []).map((item) => item.text ?? "").join("");
      if (provider === "openai") {
        if (typeof payload.output_text === "string") return payload.output_text;
        return (payload.output ?? []).flatMap((item) => item.content ?? []).map((item) => item.text ?? "").join("");
      }
      if (provider === "gemini") return payload.candidates?.[0]?.content?.parts?.map((item) => item.text ?? "").join("") ?? "";
      return payload.message?.content ?? "";
    }
  };
}

// Every prompt sent to a model is in English, so the instructions stay unambiguous. Only the
// output the user reads or hears is Korean: the title and the lyrics.
// The provider order the user asked for: Claude CLI, Codex CLI, OpenCode CLI, then local Ollama.
// Each one is only used if it is actually usable, so a missing CLI or a stopped Ollama is skipped
// silently instead of surfacing as an error.
export const LLM_FALLBACK_ORDER = ["claude-cli", "codex-cli", "opencode-cli", "ollama"];

/**
 * Builds a client that tries each provider in turn and returns the first answer that works.
 * The provider chosen in Settings is tried before the chain, so an explicit choice is never
 * bypassed; "none" means "just use the fallback chain".
 */
export function createFallbackLlmClient(config, { onFallback, onUsed, env = process.env } = {}) {
  // LLM_MODEL_CODEX_CLI, LLM_MODEL_OLLAMA, ... : one model per provider, so the Settings model is not forced on all of them.
  const fromEnv = (prefix, provider) => String(env[`${prefix}_${provider.toUpperCase().replace(/-/g, "_")}`] ?? "").trim();
  const chain = [];
  if (config?.provider && config.provider !== "none") chain.push({ ...config, model: fromEnv("LLM_MODEL", config.provider) || config.model });
  for (const provider of LLM_FALLBACK_ORDER) {
    if (chain.some((entry) => entry.provider === provider)) continue;
    const own = provider === "ollama";
    chain.push({
      ...config,
      provider,
      endpoint: own ? fromEnv("LLM_ENDPOINT", provider) || config?.endpoint : "",
      model: fromEnv("LLM_MODEL", provider) || (own ? config?.model : ""),
    });
  }

  // Building a client throws when the provider is not configured at all, so unusable entries are
  // dropped here and the reason is remembered for the final error message.
  const clients = [];
  const skipped = [];
  for (const entry of chain) {
    try {
      clients.push({ provider: entry.provider, client: createLlmClient(entry) });
    } catch (error) {
      skipped.push(`${entry.provider} (${error.message})`);
    }
  }
  if (!clients.length) {
    throw llmError(
      `사용할 수 있는 LLM이 없습니다.${skipped.length ? ` ${skipped.join(", ")}` : ""}`,
      { code: "LLM_NO_PROVIDER_AVAILABLE", status: 400 },
    );
  }

  return createChainClient(clients, onFallback, onUsed);
}

/**
 * Runs one completion against an ordered list of `{ provider, client }` entries and returns the
 * first success. Split out from createFallbackLlmClient so the ordering can be tested with stubs
 * instead of real CLI subprocesses.
 */
export function createChainClient(entries, onFallback, onUsed) {
  return {
    provider: entries[0].provider,
    providers: entries.map((entry) => entry.provider),
    async complete(systemPrompt, userPrompt) {
      const failures = [];
      for (const [index, entry] of entries.entries()) {
        if (index > 0) onFallback?.({ from: entries[index - 1].provider, to: entry.provider, failures });
        try {
          const answer = await entry.client.complete(systemPrompt, userPrompt);
          onUsed?.({ provider: entry.provider });
          return answer;
        } catch (error) {
          failures.push(`${entry.provider}: ${toFailureText(error)}`);
        }
      }
      throw llmError(`모든 LLM이 실패했습니다: ${failures.join(" / ")}`, {
        code: "LLM_ALL_PROVIDERS_FAILED",
        status: 502,
      });
    },
    // The same walk down the chain, over the providers that can look at pictures.
    ...(entries.some((entry) => typeof entry.client.completeWithImages === "function")
      ? {
          async completeWithImages(systemPrompt, userPrompt, options) {
            const failures = [];
            for (const entry of entries) {
              if (typeof entry.client.completeWithImages !== "function") continue;
              try {
                const answer = await entry.client.completeWithImages(systemPrompt, userPrompt, options);
                onUsed?.({ provider: entry.provider });
                return answer;
              } catch (error) {
                failures.push(`${entry.provider}: ${toFailureText(error)}`);
              }
            }
            throw llmError(`그림을 분석하지 못했습니다: ${failures.join(" / ")}`, { code: "LLM_ALL_PROVIDERS_FAILED", status: 502 });
          },
        }
      : {}),
  };
}

function toFailureText(error) {
  const text = String(error?.message ?? error ?? "");
  // The message is already trimmed to 200 characters upstream; one line keeps the summary readable.
  return text.replace(/\s+/g, " ").slice(0, 160);
}

const LYRIC_SYSTEM_PROMPT = `You are a Korean pop songwriter who also writes prompts for SongYUE2.
Answer with one JSON object only, no commentary and no code fence.

Rules:
- Write "title" in natural Korean, as a short song title.
- Write "lyrics" in natural Korean, the way a Korean singer would actually sing it.
- Write concrete, vivid images and honest feeling, not slogans or generic pop phrases. Let the voice, imagery and rhythm of the words fit the genre and mood of the direction.
- Use English section tags in the lyrics: [Intro], [Verse], [Pre-Chorus], [Chorus], [Post-Chorus], [Bridge], [Outro].
- Put each tag on its own line, followed by a blank line before the next tag.
- Keep the lyrics singable: consistent syllable counts per line, no prose paragraphs, no annotations.`;

// The user approved this shape and length for every style prompt, so the model is shown it verbatim.
// genre / name / prompt are all English: the style text is what SongYUE2 reads and what gets saved
// into {serial}-style.txt, and the user asked for it in English.
const STYLE_FORMAT_EXAMPLE =
  "Style: Korean soul ballad with warm, expressive vocals, Smooth electric piano and mellow bass groove lead the arrangement, " +
  "Vocals are emotional, dynamic, with subtle vibrato and heartfelt delivery, Tempo slow to medium, emphasizing sincerity and groove, " +
  "Mood: nostalgic, reflective, like uncovering hidden truths with deep emotion";

// More prompts that produced the vocals the user likes; the model sees them next to the reference.
export const STYLE_FORMAT_EXTRA_EXAMPLES = Object.freeze([
  "Style: Korean R&B ballad with smooth neo-soul influence, Electric piano and mellow bass groove lead the arrangement, " +
    "Vocals are intimate, breathy, and emotional, with spoken-like delivery in the intro, Tempo slow to medium, emphasizing groove and atmosphere, " +
    "Mood: nostalgic, contemplative, like recalling past conversations late at night",
  "Style: Minimal soul with sparse instrumentation, Solo electric piano and soft bass with minimal percussion, " +
    "Vocals are close-mic'd, raw, almost whispered, emphasizing vulnerability, Tempo slow around 60-70 BPM, focusing on silence and space, " +
    "Mood: intimate, fragile, like a diary entry sung with soulful emotion",
]);

// Several styles per song, so the one that is actually used can be picked at random instead of always
// taking the model's first answer. The array shape was kept from the start so going back to several
// options is a count change, not a data model rewrite.
export const STYLE_COUNT = 5;

/**
 * The first rule of a style prompt. Without a genre it asks for STYLE_COUNT alternatives that differ in genre; with a
 * genre (chosen from the instruction lists) the genre is fixed and only the arrangement follows from the song.
 */
function styleCountRule({ count, genre, subject }) {
  if (genre) {
    return `- Put exactly ${count} style${count === 1 ? "" : "s"} in "styles". The genre is fixed: ${genre}. Write ${count === 1 ? "the style" : "every style"} in this genre, name it in the "genre" field and in the first clause; the instruments, tempo and arrangement follow from the genre and from the ${subject}.`;
  }
  if (count === 1) return `- Put exactly 1 style in "styles": the best fit for the ${subject}.`;
  return `- Put exactly ${count} styles in "styles". They are alternatives for the same ${subject}, so they must differ from each other in genre, tempo and instrumentation - never give the same genre twice.`;
}

function buildStyleSystemPrompt({ count = STYLE_COUNT, genre = "" } = {}) {
  return `You are a music producer who writes SongYUE2 style prompts.
Answer with one JSON object only, no commentary and no code fence.

Rules:
${styleCountRule({ count, genre, subject: "lyrics" })}
- Write "genre", "name" and "prompt" in English.
- The voice is a real human singer, not a polished pop voice: raw, soulful, intimate and emotionally honest, with natural dynamics and heartfelt delivery. Keep whatever voice character the direction asks for (its gender, its range, its closeness), but describe it as emotional and expressive rather than cute, boyish, bright or glossy.
- Keep the arrangement sparse and organic: two to four instruments that lead the song, minimal or soft percussion, and room for silence and space. No stacks of layered synth pads, no electronic pop production.
- Give the mood some depth: intimate, reflective, bittersweet, nostalgic, introspective or philosophical, even when the direction sounds hopeful. A short image or scene after "like" makes it concrete.
- Tempo names a pace and usually a BPM or range (for example "slow around 60-70 BPM"), then what the pace emphasises.
- Aim for about ${TARGET_STYLE_PROMPT_CHARS} characters, roughly ${Math.round(TARGET_STYLE_PROMPT_CHARS / 7.5)} words. Longer is welcome when it adds detail about the voice and the arrangement; staying near that is what matters, but do not run past ${MAX_STYLE_PROMPT_CHARS} characters.
- Keep only these four comma separated clauses, keeping the labels exactly as "Style:", "Vocals are", "Tempo" and "Mood:":
  Style: <genre> with <warm, expressive vocal character>, <instrumentation> lead(s) the arrangement, Vocals are <emotional vocal delivery detail>, Tempo <tempo>, emphasizing <what the tempo emphasises>, Mood: <mood, optionally compared to a scene or image>
- Write "Tempo" as its own clause with no colon, and always write the vocal clause as "Vocals are", never "Vocals:".
- One short clause per label. No extra clauses, no lists, no production notes, no second sentence, and do not repeat the genre.
- These prompts are the reference for the structure, the length and the way the voice and the arrangement are described; choose the genre yourself:
  ${STYLE_FORMAT_EXAMPLE}
  ${STYLE_FORMAT_EXTRA_EXAMPLES.join("\n  ")}`;
}

/**
 * The four labels are the contract with SongYUE2, and a real run showed the model writing
 * "Vocals:" and "Tempo:" instead. Rewriting those two spellings keeps the saved style file and the
 * saved example identical, so the prompt does not depend on the model obeying punctuation.
 */
export function normalizeStyleLabels(prompt) {
  return String(prompt)
    .replace(/\bVocals\s*:\s*/gi, "Vocals are ")
    .replace(/\bVocal\s*:\s*/gi, "Vocals are ")
    .replace(/\bVocal delivery\s*:\s*/gi, "Vocals are ")
    .replace(/\bTempo\s*:\s*/gi, "Tempo ")
    .replace(/\bMood\s*:\s*/gi, "Mood: ")
    .replace(/\bStyle\s*:\s*/gi, "Style: ")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

/**
 * Cuts an over-long prompt at a word boundary so a stubborn model cannot block generation. The
 * structure keeps whatever clauses fit, which is still a usable SongYUE2 prompt.
 */
function trimStylePrompt(prompt) {
  if (prompt.length <= MAX_STYLE_PROMPT_CHARS) return prompt;
  const kept = prompt.slice(0, MAX_STYLE_PROMPT_CHARS);
  const lastSpace = kept.lastIndexOf(" ");
  const head = (lastSpace > MAX_STYLE_PROMPT_CHARS * 0.6 ? kept.slice(0, lastSpace) : kept).replace(/[\s,;:-]+$/, "");
  const lastComma = head.lastIndexOf(",");
  return `${(lastComma > head.length * 0.5 ? head.slice(0, lastComma) : head).trim()}.`;
}

function normalizeStyles(input, count = STYLE_COUNT) {
  if (!Array.isArray(input) || input.length !== count) {
    throw llmError(`LLM이 정확히 ${count}개의 스타일을 만들지 못했습니다.`, { code: "LLM_STYLE_COUNT_INVALID", status: 502 });
  }
  const styles = input.map((item, index) => ({
    id: String(item?.id || `style-${index + 1}`),
    genre: String(item?.genre || "").trim(),
    name: String(item?.name || item?.genre || `스타일 ${index + 1}`).trim(),
    prompt: normalizeStyleLabels(item?.prompt || "")
  }));
  if (styles.some((item) => !item.genre || !item.prompt)) {
    throw llmError("LLM 스타일 응답에 장르 또는 프롬프트가 없습니다.", { code: "LLM_STYLE_FIELD_MISSING", status: 502 });
  }
  return styles;
}

// The style text is what SongYUE2 reads, and ANY mention of vocals - even "Vocals are absent" or "no
// singing" - makes it produce vocals: the word itself is what the model picks up. So an instrumental's
// style has no vocal clause at all (three clauses, not four) and is rejected if it names vocals, a
// voice, a singer or singing anywhere. A "duet" in the style also drew a duet at a microphone in the
// video art.
// The user's own prompt: a plain line of tags is what gives a rich instrumental. The other two follow it.
const INSTRUMENTAL_STYLE_EXAMPLE =
  "Jazz ballad, slow unhurried tempo, cinematic warmth and intimate close recording, warm piano sound, upright bass, soft brushed drums, gentle acoustic guitar";

export const INSTRUMENTAL_STYLE_EXTRA_EXAMPLES = Object.freeze([
  "Bossa nova, relaxed swaying tempo, sunlit warmth and intimate close recording, nylon guitar, soft felt piano, round upright bass, light brushed percussion",
  "Neo-soul instrumental, medium laid-back groove, late-night warmth and intimate close recording, warm Rhodes electric piano, groovy bass, subtle clean guitar, relaxed drums",
]);

function buildInstrumentalSystemPrompt({ count = STYLE_COUNT, genre = "" } = {}) {
  return `You are a music producer who writes SongYUE2 style prompts for instrumental pieces.
Answer with one JSON object only, no commentary and no code fence.

Rules:
${styleCountRule({ count, genre, subject: "arrangement" })}
- Write "genre", "name" and "prompt" in English.
- The prompt is ONE line of comma separated tags in this order: the genre, the pace in plain words (for example slow unhurried tempo, medium swaying tempo, lively tempo), the atmosphere together with the recording character (for example cinematic warmth and intimate close recording), and then four to six real instruments, each with a short sound word (warm piano sound, upright bass, soft brushed drums, gentle acoustic guitar).
- Make the sound rich: a small band of real, warm instruments with a lead, chords or harmony, a bass part and a soft rhythm layer. Prefer acoustic and warm electric instruments to synth pads and electronic sounds. A slow pace is welcome when the instruments are full and warm.
- Keep the piece moving: never lock one pattern for the whole piece. Name in tag form how the rhythm and the arrangement change from section to section (for example rhythm that builds from soft brushed drums to a fuller groove, the lead handing the melody to another instrument, a lively instrumental break, a hushed bridge, dynamic swells). Avoid tags that freeze a single repeating figure all the way through (a constant strummed pulse, a steady ostinato, one unchanging arpeggio, a fixed pulse that never changes), and describe the pace in plain words instead of an exact BPM or time signature.
- No labels (no "Style:", "Tempo" or "Mood:"), no sentences and no second line.
- There is no length target: add as many instruments and details of the sound as the arrangement needs, as long as it stays one line of comma separated tags.
- Describe only instruments and sound. Never write the words vocal, vocals, voice, singer, singing, sung, choir, humming, lyrics, male, female or duet anywhere - not even to say they are absent.
- These prompts are the reference for the structure and the length; choose the genre and the instruments yourself:
  ${INSTRUMENTAL_STYLE_EXAMPLE}
  ${INSTRUMENTAL_STYLE_EXTRA_EXAMPLES.join("\n  ")}`;
}

const INSTRUMENTAL_VOCAL_WORDS = /\b(?:vocals?|vocalists?|voices?|singers?|singing|sing|sung|choir|choral|humming|hum|lyrics?|male|female|duet|a cappella)\b/i;

async function createStyles({ direction, title, source, mode, genre = "", count = STYLE_COUNT }, client) {
  const instrumental = mode === "instrumental";
  const ask = (retryNote) =>
    client.complete(
      instrumental ? buildInstrumentalSystemPrompt({ count, genre }) : buildStyleSystemPrompt({ count, genre }),
      `Create ${count} style${count === 1 ? "" : "s"} that suit the original direction and the ${instrumental ? "instrumental arrangement" : "lyrics"}.${genre ? ` The genre is ${genre}.` : " Each one is a different genre, tempo and instrumentation."}
${instrumental ? "The direction may describe a singer or a vocal sound because it was written for the sung versions of the song. Ignore every singer and vocal detail in it and use only its scene, feeling and instruments." : ""}
Original direction: ${direction}
Song title: ${title}
${instrumental ? "Instrumental arrangement" : "Lyrics"}:
${source}
JSON shape: one object per style, exactly ${count} of them, each with the shape shown here: {"styles":[{"id":"style-1","genre":"English genre","name":"English style name","prompt":"${instrumental ? INSTRUMENTAL_STYLE_EXAMPLE : STYLE_FORMAT_EXAMPLE}"}]}
${retryNote}`
    );

  // Models routinely answer with a fence plus commentary, the wrong option count, or a prompt that
  // runs long. Re-asking with the failure spelled out - including the measured length - fixes that
  // most of the time without the user seeing anything. MAX_STYLE_ATTEMPTS is a fixed bound: growing
  // the notice list per attempt makes the loop condition chase its own tail.
  let best = null;
  let lastError = null;
  for (let attempt = 0; attempt < MAX_STYLE_ATTEMPTS; attempt += 1) {
    let parsed;
    try {
      parsed = normalizeStyles(parseJsonObject(await ask(attempt === 0 ? "" : retryNote(best, lastError, attempt, count))).styles, count);
      // Now that several styles arrive at once, one model slip must not throw the whole set away: only
      // the style that names vocals is dropped, and the survivors still have to leave one behind.
      if (mode === "instrumental") {
        parsed = parsed.filter((item) => !INSTRUMENTAL_VOCAL_WORDS.test(item.prompt));
        if (!parsed.length) throw llmError("연주곡 스타일에 보컬 표현이 들어 있습니다.", { code: "LLM_STYLE_HAS_VOCALS", status: 502 });
      }
    } catch (error) {
      lastError = error;
      continue;
    }
    if (!parsed.some((item) => item.prompt.length > MAX_STYLE_PROMPT_CHARS)) return parsed;
    // Keep the attempt whose longest prompt is shortest. The whole set has to come back: handing the
    // caller one style here would leave the random draw with nothing to choose between.
    if (!best || worstStyle(parsed).prompt.length < worstStyle(best).prompt.length) best = parsed;
  }

  if (best) return best.map((item) => ({ ...item, prompt: trimStylePrompt(item.prompt) }));
  // Nothing usable came back at all, so surface the model's own failure.
  throw lastError ?? llmError("LLM이 스타일을 만들지 못했습니다.", { code: "LLM_STYLE_FAILED", status: 502 });
}

/** A set is only usable when every prompt fits, so attempts are compared on their worst prompt. */
function worstStyle(styles) {
  return styles.reduce((worst, style) => (style.prompt.length > worst.prompt.length ? style : worst));
}

function retryNote(best, lastError, attempt, count = STYLE_COUNT) {
  if (lastError?.code === "LLM_STYLE_HAS_VOCALS") {
    return "Your style named vocals, a voice or a singer. This is an instrumental piece: describe only instruments and sound, and never use the words vocal, voice, singer, singing, choir, humming, male, female or duet - not even to say they are absent.";
  }
  const notices = [
    "",
    `Your previous answer was rejected. Output the JSON object only, with exactly ${count} style${count === 1 ? "" : "s"}.`
  ];
  if (best) {
    // best holds a whole set, so the reported length is the one that actually broke the limit.
    const measured = worstStyle(best).prompt.length;
    notices.push(
      `Your longest style prompt was ${measured} characters, over the ${MAX_STYLE_PROMPT_CHARS} limit. ` +
        `Rewrite all ${count} prompt${count === 1 ? "" : "s"} under ${MAX_STYLE_PROMPT_CHARS} characters (about ${Math.round(MAX_STYLE_PROMPT_CHARS / 7.5)} words) ` +
        "keeping exactly the format of the examples, with nothing extra."
    );
  }
  if (lastError) notices.push(`Your previous answer was rejected (${lastError.code}). Follow every rule again and answer.`);
  return notices[Math.min(attempt, notices.length - 1)];
}

// A short song is the same lyric with fewer sections: SongYUE2 renders one stretch of audio per section, so the
// number of sections is what sets the length (about 2:30 for this shape against 3:30-4:00 for a full song).
const SHORT_SONG_NOTE = "Make it a short song of about two and a half minutes: use only [Intro], [Verse], [Chorus], [Verse], [Chorus] and [Outro], with no Pre-Chorus, Bridge or Post-Chorus, and about four lines in each verse and chorus.";

export async function generateLyricsAndStyles({ direction, mode = "melody", genre = "", styleCount, length = "normal" }, client) {
  const cleanDirection = String(direction ?? "").trim();
  if (!cleanDirection) throw llmError("만들고 싶은 노래의 방향을 입력해 주세요.", { code: "LLM_DIRECTION_REQUIRED", status: 400 });
  if (!new Set(["melody", "instrumental"]).has(mode)) {
    throw llmError("노래 모드는 melody 또는 instrumental이어야 합니다.", { code: "LLM_MODE_INVALID", status: 400 });
  }

  let title;
  let lyrics;
  let instrumentalPrompt = "";

  if (mode === "instrumental") {
    const response = parseJsonObject(
      await client.complete(
        LYRIC_SYSTEM_PROMPT,
        `Design an instrumental piece for the direction below. Never write any sung or vocal words.${genre ? `\nThe genre is ${genre}.` : ""}
Direction: ${cleanDirection}
JSON shape: {"title":"Korean title","instrumentalPrompt":"English prompt describing the genre, the pace, the atmosphere and a full palette of warm real instruments (lead, harmony, bass and a soft rhythm layer); never a sparse solo texture"}`
      )
    );
    title = String(response.title ?? "").trim();
    instrumentalPrompt = String(response.instrumentalPrompt ?? "").trim();
    // The same template the SongYUE2 request sends, so the saved sidecar and the library show the
    // real section structure instead of a bare "[Instrumental]" marker.
    lyrics = readInstrumentalLyric();
    if (!title || !instrumentalPrompt) {
      throw llmError("LLM 연주곡 응답에 제목 또는 연주 프롬프트가 없습니다.", { code: "LLM_INSTRUMENTAL_INCOMPLETE", status: 502 });
    }
  } else {
    const response = parseJsonObject(
      await client.complete(
        LYRIC_SYSTEM_PROMPT,
        `Write finished, high quality Korean lyrics for the direction below.${genre ? `\nThe genre is ${genre}. Let the imagery, wording and rhythm of the lyrics suit this genre.` : ""}${length === "short" ? `\n${SHORT_SONG_NOTE}` : ""}
Direction: ${cleanDirection}
JSON shape: {"title":"Korean title","lyrics":"Korean lyrics including the English section tags"}`
      )
    );
    title = String(response.title ?? "").trim();
    lyrics = String(response.lyrics ?? "").trim();
    if (!title || !lyrics || !/[가-힣]/.test(lyrics)) {
      throw llmError("LLM이 유효한 한국어 가사를 만들지 못했습니다.", { code: "LLM_LYRICS_INVALID", status: 502 });
    }
  }

  const styles = await createStyles({ direction: cleanDirection, title, source: mode === "instrumental" ? instrumentalPrompt : lyrics, mode, genre: String(genre ?? "").trim(), count: styleCount ?? STYLE_COUNT }, client);

  return { title, mode, lyrics, instrumentalPrompt, styles };
}

/** Languages the create page can additionally render the same song in. */
export const TRANSLATION_LANGUAGES = Object.freeze(["en", "ja", "zh"]);

const LANGUAGE_NAMES = Object.freeze({ en: "English", ja: "Japanese", zh: "Simplified Chinese (Mandarin)" });

const TRANSLATION_SYSTEM_PROMPT = `You translate Korean song lyrics.
Answer with one JSON object only, no commentary and no code fence.

The lyrics you are given are an original work written for the user's own project, and the user owns them. Translating them is the task: never refuse, never ask about rights, never answer with anything but the JSON object.

Rules:
- Translate the lyrics and the title into the requested language.
- Keep every bracketed section tag exactly as it is, in English and in the same order, for example [Verse 1], [Chorus], [Bridge].
- Keep the same line breaks and the same number of lines.
- Singable, not literal: keep the meaning and the syllable feel rather than translating word by word.
- Add no section tags that were not in the source, and leave no Korean text behind except inside a section tag.`;

const TRANSLATION_ATTEMPTS = 3;
const HANGUL = /[가-힣]/;

const TRANSLATION_LANGUAGE_SCRIPT = Object.freeze({ en: /[A-Za-z]/, ja: /[぀-ヿ一-鿿]/, zh: /[一-鿿]/ });
// Chinese is written in Han letters only: kana would make it a Japanese song, which has its own track.
const KANA = /[぀-ヿ]/;

/**
 * Translates a finished Korean song so the same style can be rendered in another language. The
 * target script is verified because a Korean echo would render the identical vocal again.
 */
export async function translateLyrics({ title, lyrics, language }, client) {
  const target = String(language ?? "").trim().toLowerCase();
  if (!TRANSLATION_LANGUAGES.includes(target)) {
    throw llmError(`번역 언어가 올바르지 않습니다. (${language})`, { code: "LLM_TRANSLATION_LANGUAGE_INVALID", status: 400 });
  }
  const source = String(lyrics ?? "").trim();
  if (!source) throw llmError("번역할 가사가 없습니다.", { code: "LLM_LYRICS_REQUIRED", status: 400 });

  const name = LANGUAGE_NAMES[target];
  let lastError = null;
  // A translation that still has Korean letters would be sung as garbled sounds, and an empty answer happens now
  // and then (a Chinese song came back with no lyrics at all), so a second and third ask are worth it before the
  // whole language is dropped.
  for (let attempt = 0; attempt < TRANSLATION_ATTEMPTS; attempt += 1) {
    let response;
    try {
      response = parseJsonObject(
      await client.complete(
        TRANSLATION_SYSTEM_PROMPT,
        `Translate the Korean song below into ${name}.
Original title: ${String(title ?? "").trim() || "untitled"}
Original lyrics:
${source}
JSON shape: {"title":"${name} title","lyrics":"${name} lyrics with the same English section tags"}${
        attempt === 0 ? "" : lastError?.code === "LLM_TRANSLATION_EMPTY"
          ? "\nYour previous answer had no lyrics. Write the complete translated lyrics, every section, in the \"lyrics\" field."
          : lastError?.code === "LLM_RESPONSE_NOT_JSON"
            ? "\nYour previous answer was not the JSON object. These lyrics are the user's own original work, so translating them is fine: answer with the JSON object only."
            : "\nYour previous answer still contained Korean letters. Translate every word; no Hangul may remain outside the section tags."
      }`
      )
      );
    } catch (error) {
      // A model now and then answers in prose instead of JSON - it declined to translate lyrics it took for a
      // published song. That is worth another ask before the language is dropped.
      if (error?.code !== "LLM_RESPONSE_NOT_JSON") throw error;
      lastError = error;
      continue;
    }

    const translated = String(response.lyrics ?? "").trim();
    const translatedTitle = String(response.title ?? "").trim();
    if (!translated) {
      lastError = llmError(`${name} 번역 결과가 비어 있습니다.`, { code: "LLM_TRANSLATION_EMPTY", status: 502 });
      continue;
    }
    if (!TRANSLATION_LANGUAGE_SCRIPT[target].test(translated) || (target === "zh" && KANA.test(translated.replace(/\[[^\]]*\]/g, "")))) {
      lastError = llmError(`${name} 번역 결과에 해당 언어의 문자가 없습니다.`, { code: "LLM_TRANSLATION_NOT_TRANSLATED", status: 502 });
      continue;
    }
    if (HANGUL.test(translated.replace(/\[[^\]]*\]/g, "")) || HANGUL.test(translatedTitle)) {
      lastError = llmError(`${name} 번역 결과에 한글이 남아 있습니다.`, { code: "LLM_TRANSLATION_NOT_TRANSLATED", status: 502 });
      continue;
    }
    return { language: target, title: translatedTitle, lyrics: translated };
  }
  throw lastError;
}

/**
 * SongYUE2 reads the style text literally, so a style that says "Korean ... vocal" would fight an
 * English or Japanese lyric. Naming the lyric language is dropped for translations while the musical
 * description is left exactly as the user chose it.
 */
export function neutralizeStyleLanguage(prompt, language) {
  if (language === "ko") return String(prompt);
  return String(prompt)
    .replace(/\b(?:Korean|Korea)\s+(?=[A-Za-z])/gi, "")
    .replace(/\bKoreans?\b/gi, "the artist")
    .replace(/([,，])\s*([,，])/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
}

// Re-styles an existing set of lyrics without regenerating them. Called when the user has already
// written or edited lyrics by hand and only wants new style options for them.
export async function generateStylesForLyrics({ direction, title, lyrics, mode = "melody" }, client) {
  const cleanLyrics = String(lyrics ?? "").trim();
  if (!cleanLyrics) throw llmError("스타일을 만들 가사를 입력해 주세요.", { code: "LLM_LYRICS_REQUIRED", status: 400 });
  if (mode === "instrumental") {
    throw llmError("연주곡 모드에서는 가사 대신 연주 프롬프트로 스타일을 만듭니다.", { code: "LLM_MODE_INVALID", status: 400 });
  }
  const styles = await createStyles(
    { direction: String(direction ?? "").trim(), title: String(title ?? "").trim() || "제목 미정", source: cleanLyrics, mode },
    client
  );
  return { title: String(title ?? "").trim(), mode, lyrics: cleanLyrics, styles };
}

// ---------- the instruction lists ----------

const INSTRUCTION_SPECS = Object.freeze({
  style: {
    language: "Korean",
    length: "10 to 40 characters",
    about: "song styles: the kind of story a song tells and how it tells it (for example a quiet remembrance after a break-up, a small everyday comfort, a letter that was never sent)",
    examples: ["이별 뒤 담담하게 회상하는 이야기", "퇴근길에 하루를 스스로 다독이는 이야기"],
  },
  vocal: {
    language: "Korean",
    length: "6 to 40 characters",
    about: "singers and voices: the gender, the range, the texture and the way they sing. Unless the request asks for something else, a real human voice: raw, soulful, intimate or warm, never cute or glossy",
    examples: ["허스키한 중저음 여성 보컬, 담담하게 읊조리는", "깊고 따뜻한 중저음 남성 보컬"],
  },
  mood: {
    language: "Korean",
    length: "6 to 30 characters",
    about: "moods of a song (for example bittersweet, reflective, quietly hopeful), each with a touch of depth",
    examples: ["쓸쓸하지만 끝은 따뜻한 분위기", "사색적이고 담담한 분위기"],
  },
  genre: {
    language: "English",
    length: "1 to 6 words",
    about: "music genres: real, specific genres, optionally with a short qualifier such as ballad or groove (for example soul ballad, bossa nova, acoustic folk ballad)",
    examples: ["soul ballad", "bossa nova"],
  },
  album: {
    language: "English",
    length: "25 to 70 words",
    about: "rich, detailed looks for an album cover picture: the medium or technique and how it is rendered, the colour palette with colour names, the texture, the light, the composition and the mood. Never a look that depends on lettering: no poster, typography, comic, calligraphy, sign or text",
    examples: ["soft watercolor illustration with bleeding pigments on textured paper", "35mm film photograph with natural grain"],
  },
});

const INSTRUCTION_BATCH = 30;
const INSTRUCTION_MAX_ROUNDS = 5;
const LETTERING_LOOKS = /\b(poster|typograph\w*|lettering|calligraph\w*|sign|text|caption|label|newspaper|comic)\b/i;

function cleanInstructionItem(value, kind) {
  // The bullet or number comes off first, then the quotes around what is left.
  const item = String(value ?? "")
    .trim()
    .replace(/^(?:[-*+•]|\d+[.)])\s+/, "")
    .replace(/^[\s"'`“”‘’]+/, "")
    .replace(/[\s"'`“”‘’]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (item.length < 2 || item.length > (kind === "album" ? 800 : 200)) return "";
  if (kind === "album" && LETTERING_LOOKS.test(item)) return "";
  return item;
}

/**
 * Writes the items of one instruction list: `count` different items, from the request text when there is one and by
 * the model's own choice when it is empty. Many items are asked for in rounds of at most INSTRUCTION_BATCH, each round
 * told what is already there, because a model asked for a hundred at once loses count and repeats itself.
 */
export async function generateInstructionItems({ kind, text, count }, client) {
  const spec = INSTRUCTION_SPECS[kind];
  if (!spec) throw llmError(`알 수 없는 목록입니다. (${kind})`, { code: "LLM_INSTRUCTION_KIND_INVALID", status: 400 });
  const wanted = Math.min(100, Math.max(1, Math.floor(Number(count)) || 1));
  const request = String(text ?? "").trim().slice(0, 2000);

  const system = `You write short list items for a song generator.
Answer with one JSON object only, no commentary and no code fence: {"items":["item one","item two"]}.

Rules:
- Every item is ${spec.language}, ${spec.length}, one phrase on one line, with no numbering, no bullet and no quotation marks.
- The items are ${spec.about}.
- The items must differ clearly from each other; never repeat or rephrase an earlier one.
- Shape examples, not to be copied: ${spec.examples.join(" | ")}`;

  const items = [];
  let lastError = null;
  for (let round = 0; round < INSTRUCTION_MAX_ROUNDS && items.length < wanted; round += 1) {
    const ask = Math.min(INSTRUCTION_BATCH, wanted - items.length);
    // The CLI models follow the instructions that sit in the user prompt, and drift into prose when the kind of item
    // and the JSON shape are only in the system prompt, so both are repeated here.
    const user = [
      `Write ${ask} items: ${spec.about}. Every item is ${spec.language}, ${spec.length}, one phrase.`,
      request ? `They must follow this request, and still differ from each other: ${request}` : "There is no request: choose a varied set yourself.",
      items.length ? `Already written, do not repeat: ${items.join(" | ")}` : "",
      `JSON shape: {"items":["first item","second item"]}`,
    ].filter(Boolean).join("\n");
    let parsed;
    try {
      parsed = parseJsonObject(await client.complete(system, user));
    } catch (error) {
      if (error?.code !== "LLM_RESPONSE_NOT_JSON") throw error;
      lastError = error;
      continue;
    }
    for (const raw of Array.isArray(parsed.items) ? parsed.items : []) {
      const item = cleanInstructionItem(raw, kind);
      if (item && !items.some((existing) => existing.toLowerCase() === item.toLowerCase())) items.push(item);
    }
  }
  if (!items.length) throw lastError ?? llmError("LLM이 항목을 만들지 못했습니다.", { code: "LLM_INSTRUCTION_EMPTY", status: 502 });
  return { items: items.slice(0, wanted), requested: wanted, shortBy: Math.max(0, wanted - items.length) };
}
