import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SongYueError } from "./errors.mjs";

export const OUTPUT_FORMATS = Object.freeze(["wav", "mp3", "mp4"]);
export const GENERATION_MODES = Object.freeze(["melody", "instrumental"]);

// SongYUE2's installed name of "instrumental cot full loras · ar_lora_inst_v3abc": the LoRA an instrumental
// song uses when the request does not name one. The choices live in Settings; this is the fallback.
export const INSTRUMENTAL_LORA = Object.freeze({ name: "instrumental-cot-full-loras-ar_lora_inst_v3abc", strength: 1 });

/** The instrumental LoRA a request asks for, or the default when it is missing or malformed. */
export function resolveInstrumentalLora(value) {
  const name = typeof value?.name === "string" ? value.name.trim() : "";
  const strength = Number(value?.strength);
  if (!name) return { ...INSTRUMENTAL_LORA };
  return { name, strength: Number.isFinite(strength) && strength >= 0 && strength <= 2 ? strength : INSTRUMENTAL_LORA.strength };
}

const DEFAULTS = Object.freeze({
  mode: "melody",
  count: 1,
  loraEnabled: false,
  loraStrength: 0.7,
  aiPolish: true,
  postprocess: true,
  postprocessPreset: "mastering-1",
  outputFormat: "mp4",
});

function requiredText(value, fieldName) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new SongYueError(`${fieldName} 항목을 입력해 주세요.`, {
      code: "INVALID_REQUEST",
      status: 400,
    });
  }
  return value.trim();
}

function optionalText(value) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function boundedNumber(value, fallback, min, max, fieldName) {
  const number = value === undefined ? fallback : Number(value);
  if (!Number.isFinite(number) || number < min || number > max) {
    throw new SongYueError(`${fieldName} 값은 ${min} 이상 ${max} 이하여야 합니다.`, {
      code: "INVALID_REQUEST",
      status: 400,
    });
  }
  return number;
}

function booleanValue(value, fallback, fieldName) {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") {
    throw new SongYueError(`${fieldName} 값은 참 또는 거짓이어야 합니다.`, {
      code: "INVALID_REQUEST",
      status: 400,
    });
  }
  return value;
}

function selectStyle(input) {
  const directStyle = optionalText(input.style);
  if (directStyle) {
    return { style: directStyle, styleIndex: null, styleCandidates: [] };
  }

  // One style is what the generator produces now, but a 4-candidate array is still accepted so the
  // compare-and-pick flow can come back without changing this contract again.
  if (!Array.isArray(input.styles) || (input.styles.length !== 1 && input.styles.length !== 4)) {
    throw new SongYueError("스타일 후보가 1개 또는 4개 필요합니다.", {
      code: "INVALID_REQUEST",
      status: 400,
    });
  }

  const styleCandidates = input.styles.map((style, index) =>
    requiredText(style, `${index + 1}번째 스타일`),
  );
  const styleIndex = boundedNumber(input.selectedStyleIndex, 0, 0, styleCandidates.length - 1, "선택한 스타일 번호");
  if (!Number.isInteger(styleIndex)) {
    throw new SongYueError("선택한 스타일 번호는 정수여야 합니다.", {
      code: "INVALID_REQUEST",
      status: 400,
    });
  }
  return { style: styleCandidates[styleIndex], styleIndex, styleCandidates };
}

/**
 * Instrumental songs still send a lyric: SongYUE2 needs the section markers to lay the track out.
 * The fixed `data/instrumental-lyric.txt` template is used instead of an empty string, so the
 * instrumental track gets the same structure a song with vocals would.
 */
export function instrumentalLyricPath() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "data", "instrumental-lyric.txt");
}

export function readInstrumentalLyric() {
  try {
    const cleaned = readFileSync(instrumentalLyricPath(), "utf8").replace(/^\uFEFF/, "").trim();
    // An empty or missing file must not become an empty lyric, so the bare marker is the fallback.
    return cleaned || "[Instrumental]";
  } catch {
    return "[Instrumental]";
  }
}

export function normalizeGenerationRequest(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new SongYueError("음악 생성 요청 형식이 올바르지 않습니다.", {
      code: "INVALID_REQUEST",
      status: 400,
    });
  }

  const mode = input.mode ?? DEFAULTS.mode;
  if (!GENERATION_MODES.includes(mode)) {
    throw new SongYueError("생성 모드는 melody 또는 instrumental이어야 합니다.", {
      code: "INVALID_REQUEST",
      status: 400,
    });
  }

  const count = boundedNumber(input.count, DEFAULTS.count, 1, 100, "생성 곡 수");
  if (!Number.isInteger(count)) {
    throw new SongYueError("생성 곡 수는 정수여야 합니다.", {
      code: "INVALID_REQUEST",
      status: 400,
    });
  }

  const outputFormat = input.outputFormat ?? DEFAULTS.outputFormat;
  if (!OUTPUT_FORMATS.includes(outputFormat)) {
    throw new SongYueError("출력 형식은 wav, mp3, mp4 중 하나여야 합니다.", {
      code: "INVALID_REQUEST",
      status: 400,
    });
  }

  // An instrumental song always uses exactly one instrumental LoRA (the one chosen in Settings and on the
  // create page, else the default): without it the model sometimes sings. The ordinary LoRA fields of the
  // form are ignored for it so no instrumental song skips the LoRA or stacks a second one.
  const instrumental = mode === "instrumental";
  const instrumentalLora = instrumental ? resolveInstrumentalLora(input.instrumentalLora) : undefined;
  const loraEnabled = instrumental ? true : booleanValue(input.loraEnabled, DEFAULTS.loraEnabled, "LoRA 적용 여부");
  const loraName = instrumental ? instrumentalLora.name : optionalText(input.loraName);
  const loraStrength = instrumental ? instrumentalLora.strength : boundedNumber(input.loraStrength, DEFAULTS.loraStrength, 0, 2, "LoRA 강도");
  if (loraEnabled && !loraName) {
    throw new SongYueError("LoRA를 적용하려면 LoRA 이름을 입력해 주세요.", {
      code: "INVALID_REQUEST",
      status: 400,
    });
  }

  const outputRoot = optionalText(input.outputRoot);
  if (outputRoot && !path.isAbsolute(outputRoot)) {
    throw new SongYueError("출력 폴더는 절대 경로로 입력해 주세요.", {
      code: "INVALID_REQUEST",
      status: 400,
    });
  }

  const styleSelection = selectStyle(input);
  return {
    title: optionalText(input.title),
    lyric: mode === "instrumental" ? readInstrumentalLyric() : requiredText(input.lyric ?? input.lyrics, "가사"),
    ...styleSelection,
    mode,
    count,
    loraEnabled,
    loraName: loraEnabled ? loraName : undefined,
    loraStrength,
    instrumentalLora,
    aiPolish: booleanValue(input.aiPolish, DEFAULTS.aiPolish, "AI 곡 다듬기 여부"),
    postprocess: booleanValue(input.postprocess, DEFAULTS.postprocess, "후처리 여부"),
    postprocessPreset: optionalText(input.postprocessPreset) ?? DEFAULTS.postprocessPreset,
    outputFormat,
    outputRoot,
    modelId: optionalText(input.modelId),
    seed: input.seed,
    steps: input.steps,
    cot: optionalText(input.cot),
    vocalGender: optionalText(input.vocalGender),
    abc: optionalText(input.abc),
  };
}

export function buildSongYuePayload(request, output) {
  return {
    lyric: request.lyric,
    style: request.style,
    mode: request.mode,
    ...(request.title ? { title: request.title } : {}),
    ...(request.loraEnabled
      ? { loraName: request.loraName, loraStrength: request.loraStrength }
      : {}),
    aiPolish: request.aiPolish,
    postprocess: request.postprocess,
    ...(request.postprocess ? { postprocessPreset: request.postprocessPreset } : {}),
    outputFormat: request.outputFormat,
    outputFolder: output.folder,
    fileName: output.fileName,
    responseMode: "path",
    ...(request.modelId ? { modelId: request.modelId } : {}),
    ...(request.seed !== undefined ? { seed: request.seed } : {}),
    ...(request.steps !== undefined ? { steps: request.steps } : {}),
    ...(request.cot ? { cot: request.cot } : {}),
    ...(request.vocalGender ? { vocalGender: request.vocalGender } : {}),
    ...(request.abc ? { abc: request.abc } : {}),
  };
}
