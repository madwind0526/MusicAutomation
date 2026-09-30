import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SongYueError } from "../songyue/errors.mjs";

// Three separate fields that are mixed at random, so a few dozen phrases give thousands of distinct
// song directions. The file is plain JSON on purpose: the user edits it to add or remove phrases.
export function directionPoolPath() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "data", "direction-pool.json");
}

const FIELDS = ["content", "vocal", "mood"];

export function readDirectionPool(filePath = directionPoolPath()) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8").replace(/^﻿/, ""));
  } catch (error) {
    throw new SongYueError(`방향 문구 파일을 읽지 못했습니다 (${filePath}): ${error.message}`, {
      code: "DIRECTION_POOL_INVALID",
      status: 500,
    });
  }
  const pool = {};
  for (const field of FIELDS) {
    const phrases = Array.isArray(parsed?.[field])
      ? parsed[field].filter((item) => typeof item === "string" && item.trim()).map((item) => item.trim())
      : [];
    if (!phrases.length) {
      throw new SongYueError(`방향 문구 파일의 "${field}" 항목에 문구가 하나 이상 있어야 합니다.`, {
        code: "DIRECTION_POOL_INVALID",
        status: 500,
      });
    }
    pool[field] = phrases;
  }
  return pool;
}

/**
 * Builds one song direction from the pool: what the song is about, who sings it and how it feels.
 * An instrumental piece has no singer, so a vocal phrase would only mislead the arrangement.
 */
export function pickDirection({ mode = "melody", random = Math.random, pool = readDirectionPool() } = {}) {
  const pick = (phrases) => phrases[Math.floor(random() * phrases.length)];
  const parts = [pick(pool.content)];
  const tail = mode === "instrumental" ? [pick(pool.mood)] : [pick(pool.vocal), pick(pool.mood)];
  return `${parts[0]}. ${tail.join(", ")}.`;
}
