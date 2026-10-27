import assert from "node:assert/strict";
import test from "node:test";
import { isDue, normalizeSchedule } from "./scheduler.mjs";

test("기본 예약은 꺼짐, 20:00, 5곡이다", () => {
  assert.deepEqual(normalizeSchedule(undefined), { enabled: false, time: "20:00", count: 5 });
  assert.deepEqual(normalizeSchedule({ enabled: true, time: "25:99", count: 0 }), { enabled: true, time: "20:00", count: 1 });
});

test("정해진 시각부터 하루에 한 번만 실행된다", () => {
  const schedule = { enabled: true, time: "20:00", count: 5 };
  assert.equal(isDue(schedule, "", new Date(2026, 9, 27, 19, 59)), false);
  assert.equal(isDue(schedule, "", new Date(2026, 9, 27, 20, 0)), true);
  assert.equal(isDue(schedule, "2026-10-27", new Date(2026, 9, 27, 21, 0)), false);
  assert.equal(isDue(schedule, "2026-10-26", new Date(2026, 9, 27, 20, 0, 40)), true);
  assert.equal(isDue(schedule, "2026-10-26", new Date(2026, 9, 27, 20, 1)), false);
  assert.equal(isDue({ ...schedule, enabled: false }, "", new Date(2026, 9, 27, 20, 1)), false);
});
