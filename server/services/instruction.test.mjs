import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  DEFAULT_SEASON_MONTHS,
  INSTRUCTION_KINDS,
  chooseSeason,
  composeDirection,
  createInstructionService,
  createRandom,
  makeSeed,
  normalizeInstructionSettings,
  parseInstructionMarkdown,
  parseMonthRanges,
  safeInstructionFileName,
  seasonForMonth,
  serializeInstructionMarkdown,
} from "./instruction.mjs";

// ---------- seasons ----------

test("월 범위는 숫자, 범위, 쉼표 목록을 읽고 12-3처럼 해를 넘기는 범위도 읽는다", () => {
  assert.deepEqual([...parseMonthRanges("4-5").months], [4, 5]);
  assert.deepEqual([...parseMonthRanges("9").months], [9]);
  assert.deepEqual([...parseMonthRanges("3,4").months], [3, 4]);
  assert.deepEqual([...parseMonthRanges("6 - 8, 12").months].sort((a, b) => a - b), [6, 7, 8, 12]);
  assert.deepEqual([...parseMonthRanges("12-3").months].sort((a, b) => a - b), [1, 2, 3, 12], "12월부터 3월까지");
});

test("월이 아닌 것과 범위를 벗어난 월은 오류로 알린다", () => {
  assert.match(parseMonthRanges("봄").error, /월이 아닙니다/);
  assert.match(parseMonthRanges("13").error, /1부터 12/);
  assert.match(parseMonthRanges("0-3").error, /1부터 12/);
  assert.match(parseMonthRanges("").error, /입력/);
});

test("기본 월 구분으로 달마다 계절이 정해진다", () => {
  assert.deepEqual(DEFAULT_SEASON_MONTHS, { spring: "4-5", summer: "6-8", autumn: "9-11", winter: "12-3" });
  const bySeason = (month) => seasonForMonth(month);
  assert.equal(bySeason(4), "spring");
  assert.equal(bySeason(5), "spring");
  assert.equal(bySeason(7), "summer");
  assert.equal(bySeason(10), "autumn");
  assert.equal(bySeason(12), "winter");
  assert.equal(bySeason(1), "winter");
  assert.equal(bySeason(3), "winter", "겨울은 12-3이라 3월은 겨울");
});

test("월 구분을 바꾸면 그대로 따르고, 어느 계절에도 없는 달은 계절이 없다", () => {
  const months = { spring: "3-5", summer: "6-8", autumn: "9-10", winter: "12-2" };
  assert.equal(seasonForMonth(3, months), "spring");
  assert.equal(seasonForMonth(10, months), "autumn");
  assert.equal(seasonForMonth(11, months), null, "11월은 어디에도 없다");
});

test("자동이면 오늘 달의 계절, 아니면 체크한 계절 중 하나, 아무것도 없으면 계절 없음", () => {
  const base = normalizeInstructionSettings({});
  assert.equal(base.seasonAuto, true, "기본은 자동");
  const october = new Date(2026, 9, 6, 14, 30);
  assert.equal(chooseSeason({ instruction: base, random: () => 0, date: october }).season, "autumn");
  assert.equal(chooseSeason({ instruction: base, random: () => 0, date: october }).source, "auto");

  // Manual: the checked seasons are the choices, whatever the month is.
  const manual = normalizeInstructionSettings({ seasonAuto: false, seasons: { spring: true, winter: true } });
  const picked = new Set(Array.from({ length: 40 }, (_, index) => chooseSeason({ instruction: manual, random: createRandom(index), date: october }).season));
  assert.deepEqual([...picked].sort(), ["spring", "winter"]);
  assert.equal(chooseSeason({ instruction: manual, random: () => 0, date: october }).source, "manual");

  const none = normalizeInstructionSettings({ seasonAuto: false });
  assert.equal(chooseSeason({ instruction: none, random: () => 0, date: october }), null);
});

// ---------- settings ----------

test("설정은 기본값을 채우고 파일 이름과 개수를 안전하게 고친다", () => {
  const defaults = normalizeInstructionSettings(undefined);
  assert.deepEqual(INSTRUCTION_KINDS, ["style", "vocal", "mood", "genre", "album"]);
  assert.equal(defaults.items.style.file, "style.md");
  assert.equal(defaults.items.album.count, 30);

  const odd = normalizeInstructionSettings({
    items: {
      style: { file: "..\\..\\Windows\\evil", count: 9999, text: "가을 감성" },
      vocal: { file: "my vocals.MD", count: -4 },
      mood: { file: "", count: "abc" },
    },
    seasonMonths: { spring: "봄", summer: "6-8" },
  });
  assert.equal(odd.items.style.file, "evil.md", "폴더 부분은 버린다");
  assert.equal(odd.items.style.count, 100);
  assert.equal(odd.items.style.text, "가을 감성");
  assert.equal(odd.items.vocal.file, "my vocals.MD");
  assert.equal(odd.items.vocal.count, 1);
  assert.equal(odd.items.mood.file, "mood.md");
  assert.equal(odd.items.mood.count, 20);
  assert.equal(odd.seasonMonths.spring, "4-5", "월이 아니면 기본값");
  assert.equal(odd.seasonMonths.summer, "6-8");
});

test("파일 이름은 폴더를 벗어나지 못하고 항상 .md로 끝난다", () => {
  assert.equal(safeInstructionFileName("../secret", "style.md"), "secret.md");
  assert.equal(safeInstructionFileName("a/b/c.md", "style.md"), "c.md");
  assert.equal(safeInstructionFileName("가을 노래", "style.md"), "가을 노래.md");
  assert.equal(safeInstructionFileName("   ", "style.md"), "style.md");
  assert.equal(safeInstructionFileName("<>:*?", "style.md"), "style.md");
});

// ---------- the random numbers ----------

test("시드는 날짜와 시간을 YYMMDDHHMM 한 숫자로 만든다", () => {
  assert.equal(makeSeed(new Date(2026, 9, 6, 14, 30)), 2610061430);
  assert.equal(makeSeed(new Date(2027, 0, 2, 3, 4)), 2701020304);
});

test("같은 시드는 같은 난수열을, 다른 시드는 다른 난수열을 만든다", () => {
  const first = createRandom(2610061430);
  const again = createRandom(2610061430);
  const sequence = Array.from({ length: 8 }, () => first());
  assert.deepEqual(sequence, Array.from({ length: 8 }, () => again()));
  assert.ok(sequence.every((value) => value >= 0 && value < 1));
  assert.notDeepEqual(sequence, Array.from({ length: 8 }, createRandom(2610061431)));
});

test("난수는 골고루 퍼진다", () => {
  const random = createRandom(2610061430);
  const buckets = new Array(10).fill(0);
  for (let index = 0; index < 5000; index += 1) buckets[Math.floor(random() * 10)] += 1;
  assert.ok(buckets.every((count) => count > 380 && count < 620), `쏠림: ${buckets.join(",")}`);
});

// ---------- the markdown files ----------

test("마크다운은 한 줄에 하나씩 읽고 제목·인용·빈 줄·중복은 건너뛴다", () => {
  const text = "﻿# 제목\n\n> 안내 문구\n\n- 첫째\n* 둘째\n1. 셋째\n넷째 (표시 없음)\n- 첫째\n<!-- 주석 -->\n  - 다섯째  \n";
  assert.deepEqual(parseInstructionMarkdown(text), ["첫째", "둘째", "셋째", "넷째 (표시 없음)", "다섯째"]);
});

test("저장한 마크다운을 다시 읽으면 같은 목록이 나온다", () => {
  const items = ["soul ballad", "acoustic folk ballad", "bossa nova"];
  const text = serializeInstructionMarkdown({ title: "장르", items });
  assert.ok(text.startsWith("# 장르"));
  assert.deepEqual(parseInstructionMarkdown(text), items);
});

// ---------- the service ----------

async function makeService(settings = {}, seeds = {}, now = () => new Date(2026, 9, 6, 14, 30)) {
  const root = await mkdtemp(path.join(os.tmpdir(), "instruction-"));
  const service = createInstructionService({ root, getSettings: async () => ({ instruction: settings }), seeds, now });
  return { root, service };
}

const SEEDS = {
  style: ["이별 뒤 담담한 회상", "작은 일상의 위로"],
  vocal: ["허스키한 여성 보컬", "깊은 중저음 남성 보컬"],
  mood: ["쓸쓸하고 따뜻한 분위기"],
  genre: ["soul ballad", "bossa nova"],
  album: ["thick oil painting", "35mm film photograph"],
};

test("처음에는 시드로 파일을 만들고, 이미 있는 파일은 덮어쓰지 않는다", async () => {
  const { root, service } = await makeService({}, SEEDS);
  assert.deepEqual(await service.ensureSeeded(), ["style", "vocal", "mood", "genre", "album"]);
  const text = await readFile(path.join(root, "instruction", "genre.md"), "utf8");
  assert.deepEqual(parseInstructionMarkdown(text), ["soul ballad", "bossa nova"]);

  await writeFile(path.join(root, "instruction", "genre.md"), "- 내가 쓴 장르\n", "utf8");
  assert.deepEqual(await service.ensureSeeded(), [], "다시 시작해도 손으로 고친 파일은 그대로");
  assert.deepEqual(await service.items("genre"), ["내가 쓴 장르"]);
});

test("파일을 손으로 고치면 다음 곡부터 바뀐 목록을 쓴다", async () => {
  const { root, service } = await makeService({}, SEEDS);
  await service.ensureSeeded();
  assert.equal((await service.items("mood")).length, 1);
  await new Promise((resolve) => setTimeout(resolve, 20));
  await writeFile(path.join(root, "instruction", "mood.md"), "- 하나\n- 둘\n- 셋\n", "utf8");
  assert.deepEqual(await service.items("mood"), ["하나", "둘", "셋"]);
});

test("설정에 정한 파일 이름을 읽고 쓴다", async () => {
  const { root, service } = await makeService({ items: { vocal: { file: "my-voices.md" } } }, SEEDS);
  await service.ensureSeeded();
  assert.deepEqual((await service.items("vocal")).length, 2);
  const saved = await service.write("vocal", ["새 목소리 하나"], "my-voices");
  assert.equal(saved, "my-voices.md");
  assert.deepEqual(parseInstructionMarkdown(await readFile(path.join(root, "instruction", "my-voices.md"), "utf8")), ["새 목소리 하나"]);
  assert.deepEqual(await service.items("vocal"), ["새 목소리 하나"]);
});

test("한 곡의 구성은 각 목록에서 하나씩 뽑고 같은 시드면 같은 곡이 된다", async () => {
  const { service } = await makeService({}, SEEDS);
  await service.ensureSeeded();
  const seed = makeSeed(new Date(2026, 9, 6, 14, 30));
  const first = await service.pickSong({ random: createRandom(seed) });
  const again = await service.pickSong({ random: createRandom(seed) });
  assert.deepEqual(first, again);
  assert.ok(SEEDS.style.includes(first.style) && SEEDS.vocal.includes(first.vocal) && SEEDS.mood.includes(first.mood));
  assert.ok(SEEDS.genre.includes(first.genre) && SEEDS.album.includes(first.album));
  assert.equal(first.season, "autumn", "10월 6일이라 자동으로 가을");
  assert.equal(first.seasonLabel, "가을");

  // The next song of a batch comes from the same generator, so it is another draw.
  const random = createRandom(seed);
  const songs = [];
  for (let index = 0; index < 12; index += 1) songs.push(await service.pickSong({ random }));
  assert.ok(new Set(songs.map((song) => `${song.style}|${song.vocal}|${song.genre}|${song.album}`)).size > 3, "곡마다 구성이 다르다");
});

test("목록이 비어 있으면 그 항목만 빠지고, 스타일·보컬·분위기가 모두 없으면 null이다", async () => {
  const { service } = await makeService({}, { style: ["이야기"] });
  await service.ensureSeeded();
  const picks = await service.pickSong({ random: createRandom(1) });
  assert.equal(picks.style, "이야기");
  assert.equal(picks.vocal, undefined);
  assert.equal(picks.genre, undefined);

  const empty = await makeService({}, {});
  await empty.service.ensureSeeded();
  assert.equal(await empty.service.pickSong({ random: createRandom(1) }), null);
});

test("상태는 목록마다 파일 이름과 개수, 자동으로 고를 계절을 알려 준다", async () => {
  const { service } = await makeService({}, SEEDS, () => new Date(2026, 0, 15));
  await service.ensureSeeded();
  const status = await service.status();
  assert.equal(status.kinds.length, 5);
  assert.deepEqual(status.kinds.map((item) => [item.kind, item.file, item.count]), [
    ["style", "style.md", 2], ["vocal", "vocal.md", 2], ["mood", "mood.md", 1], ["genre", "genre.md", 2], ["album", "album.md", 2],
  ]);
  assert.equal(status.today.month, 1);
  assert.equal(status.today.autoSeason, "winter");
  assert.equal(status.today.autoSeasonLabel, "겨울");
});

// ---------- the direction ----------

test("곡 방향은 이야기, 계절, 보컬과 분위기를 한 문장으로 잇는다", () => {
  const picks = { style: "이별 뒤 담담한 회상", vocal: "허스키한 여성 보컬", mood: "쓸쓸하고 따뜻한 분위기", seasonLabel: "가을" };
  assert.equal(composeDirection(picks), "이별 뒤 담담한 회상. 가을에 어울리는 노래. 허스키한 여성 보컬, 쓸쓸하고 따뜻한 분위기.");
  assert.equal(composeDirection({ ...picks, seasonLabel: "" }), "이별 뒤 담담한 회상. 허스키한 여성 보컬, 쓸쓸하고 따뜻한 분위기.");
  assert.equal(composeDirection(picks, { instrumental: true }), "이별 뒤 담담한 회상. 가을에 어울리는 노래. 쓸쓸하고 따뜻한 분위기.", "연주곡에는 보컬을 넣지 않는다");
});
