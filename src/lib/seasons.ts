import type { Season } from "../types";
import { SEASONS } from "../types";

/**
 * "4-5", "12-3" (a range that runs backwards goes over the new year), "9", "3,4" or "6-8, 12" -> the months they name.
 * Mirrors the server's parser so the form can show a mistake before anything is saved.
 */
export function parseMonthRanges(text: string): { months: Set<number>; error: string } {
  const months = new Set<number>();
  const cleaned = text.replace(/\s*[-~–]\s*/g, "-").trim();
  if (!cleaned) return { months, error: "월을 입력해 주세요." };
  for (const token of cleaned.split(/[,\s]+/).filter(Boolean)) {
    const match = /^(\d{1,2})(?:-(\d{1,2}))?$/.exec(token);
    if (!match) return { months, error: `"${token}"은(는) 월이 아닙니다.` };
    const from = Number(match[1]);
    const to = match[2] === undefined ? from : Number(match[2]);
    if (from < 1 || from > 12 || to < 1 || to > 12) return { months, error: `월은 1부터 12까지입니다. (${token})` };
    for (let month = from; ; month = (month % 12) + 1) {
      months.add(month);
      if (month === to) break;
    }
  }
  return { months, error: "" };
}

/** The first season whose months contain the month, in the order spring, summer, autumn, winter. */
export function seasonForMonth(month: number, seasonMonths: Record<Season, string>): Season | null {
  for (const season of SEASONS) {
    const { months, error } = parseMonthRanges(seasonMonths[season] ?? "");
    if (!error && months.has(month)) return season;
  }
  return null;
}
