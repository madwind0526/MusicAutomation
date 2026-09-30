import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import { composeArgs, composeVideo } from "./video-compose.mjs";
import { coverSeed } from "./song-video.mjs";

test("영상은 그림 한 장과 오디오를 16:9 mp4로 합친다", () => {
  const args = composeArgs({ imagePath: "cover.jpg", audioPath: "song.wav", outputPath: "out.mp4" });
  assert.equal(args.at(-1), "out.mp4");
  assert.ok(args.includes("-shortest"), "the video ends with the song");
  assert.ok(args.includes("libx264") && args.includes("aac"));
  const filter = args[args.indexOf("-filter_complex") + 1];
  assert.match(filter, /1280:720/);
  assert.match(filter, /boxblur/);
  assert.match(filter, /overlay/);
});

function fakeSpawn(code, stderr = "") {
  return () => {
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    queueMicrotask(() => {
      if (stderr) child.stderr.emit("data", stderr);
      child.emit("close", code);
    });
    return child;
  };
}

test("ffmpeg가 실패하면 사유와 함께 오류로 알린다", async () => {
  await assert.rejects(
    () => composeVideo({ imagePath: "a", audioPath: "b", outputPath: "c", spawnImpl: fakeSpawn(1, "Invalid data found") }),
    /Invalid data found/,
  );
  assert.equal(await composeVideo({ imagePath: "a", audioPath: "b", outputPath: "c", spawnImpl: fakeSpawn(0) }), "c");
});

test("표지 시드는 같은 곡이면 같고 곡 번호마다 다르다", () => {
  assert.equal(coverSeed("job-1", 1), coverSeed("job-1", 1));
  assert.notEqual(coverSeed("job-1", 1), coverSeed("job-1", 2));
  assert.notEqual(coverSeed("job-1", 1), coverSeed("job-2", 1));
});
