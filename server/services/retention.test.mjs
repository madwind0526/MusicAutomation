import assert from "node:assert/strict";
import test from "node:test";
import { applyRetention, cutoffStamp, dateStampOf, findExpired, normalizeRetentionDays } from "./retention.mjs";

const NOW = new Date(2026, 9, 8, 13, 0); // 2026-10-08

const song = (dateStamp, serial = 1) => ({ id: `${dateStamp}-${serial}`, stem: `${dateStamp}-${serial}`, dateStamp, root: "G:/archive" });
const job = (iso, id = iso) => ({ id, createdAt: iso });

test("보관 기간은 -1(삭제 안 함) 이상의 정수만 받고 아니면 3일이다", () => {
  assert.equal(normalizeRetentionDays(-1), -1);
  assert.equal(normalizeRetentionDays(7), 7);
  assert.equal(normalizeRetentionDays("7"), 7);
  assert.equal(normalizeRetentionDays(0), 0);
  assert.equal(normalizeRetentionDays(undefined), 3);
  assert.equal(normalizeRetentionDays(""), 3);
  assert.equal(normalizeRetentionDays(2.5), 3);
  assert.equal(normalizeRetentionDays(-5), 3);
  assert.equal(normalizeRetentionDays("abc"), 3);
});

test("날짜는 곡 번호의 YYMMDD 로 바꾼다", () => {
  assert.equal(dateStampOf(new Date(2026, 9, 8)), "261008");
  assert.equal(dateStampOf(new Date(2027, 0, 5)), "270105");
});

test("3일이면 오늘 포함 4일 전까지 남기고 그보다 앞은 지운다", () => {
  assert.equal(cutoffStamp(NOW, 3), "261005");
  const { songs } = findExpired({ songs: [song("261008"), song("261005"), song("261004"), song("260901")], days: 3, now: NOW });
  assert.deepEqual(songs.map((item) => item.dateStamp), ["261004", "260901"]);
});

test("달이나 해가 바뀌어도 날짜를 올바르게 센다", () => {
  const newYear = new Date(2027, 0, 2);
  assert.equal(cutoffStamp(newYear, 7), "261226");
  assert.equal(cutoffStamp(new Date(2026, 2, 1), 1), "260228");
});

test("-1 이면 아무것도 지우지 않는다", () => {
  const result = findExpired({ songs: [song("200101")], jobs: [job("2020-01-01T00:00:00Z")], days: -1, now: NOW });
  assert.deepEqual(result, { songs: [], jobs: [] });
});

test("작업은 만든 날을 기준으로 지운다", () => {
  const old = job(new Date(2026, 9, 1, 9).toISOString(), "old");
  const fresh = job(new Date(2026, 9, 7, 9).toISOString(), "fresh");
  const { jobs } = findExpired({ jobs: [old, fresh, { id: "bad", createdAt: "x" }], days: 3, now: NOW });
  assert.deepEqual(jobs.map((item) => item.id), ["old"]);
});

test("날짜를 알 수 없는 곡은 지우지 않는다", () => {
  const { songs } = findExpired({ songs: [{ ...song("261001"), dateStamp: "abc" }, { ...song("261001"), dateStamp: undefined }], days: 3, now: NOW });
  assert.equal(songs.length, 0);
});

test("지울 때 곡, 작업, 숨김 표시를 함께 정리하고 실패한 것은 세어 둔다", async () => {
  const deleted = [];
  const removedJobs = [];
  let forgotten = [];
  const result = await applyRetention({
    days: 3,
    now: NOW,
    songs: [song("261001", 1), song("261001", 2), song("261008", 1)],
    jobs: [job(new Date(2026, 9, 1).toISOString(), "j1")],
    deleteSong: async (item) => {
      if (item.id === "261001-2") throw new Error("locked");
      deleted.push(item.id);
      return true;
    },
    removeJob: (id) => {
      removedJobs.push(id);
      return true;
    },
    forget: async (stems) => {
      forgotten = stems;
    },
  });
  assert.deepEqual(deleted, ["261001-1"]);
  assert.deepEqual(removedJobs, ["j1"]);
  assert.deepEqual(forgotten, ["261001-1"]);
  assert.deepEqual({ songs: result.songs, jobs: result.jobs, failed: result.failed }, { songs: 1, jobs: 1, failed: 1 });
});
