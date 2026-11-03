import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import { parseDuration, withDurations } from "./song-duration.mjs";

test("ffmpeg 출력에서 재생 시간을 초로 읽는다", () => {
  assert.equal(parseDuration("  Duration: 00:03:21.50, start: 0.0, bitrate: 128 kb/s"), 201.5);
  assert.equal(parseDuration("  Duration: 01:00:00.00, start"), 3600);
  assert.equal(parseDuration("Duration: N/A"), null);
});

function fakeSpawn(text, calls) {
  return () => {
    calls.count += 1;
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    setImmediate(() => { child.stderr.emit("data", text); child.emit("close", 1); });
    return child;
  };
}

test("곡마다 durationSec를 붙이고 같은 파일은 다시 재지 않는다", async () => {
  const calls = { count: 0 };
  const songs = [{ path: "a.mp3", size: 1, modifiedAt: "t" }, { path: "b.mp3", size: 2, modifiedAt: "t" }];
  const spawnImpl = fakeSpawn("Duration: 00:02:00.00,", calls);

  const first = await withDurations(songs, { spawnImpl });
  assert.deepEqual(first.map((song) => song.durationSec), [120, 120]);
  await withDurations(songs, { spawnImpl });
  assert.equal(calls.count, 2);
});
