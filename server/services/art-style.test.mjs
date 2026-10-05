import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_ART_STYLE, pickArtStyle, readArtStyles } from "./art-style.mjs";
import { buildComfyPrompt } from "./cover-art.mjs";
import { coverSeed } from "./song-video.mjs";

test("화풍 목록은 30개이고 서로 겹치지 않는다", () => {
  const styles = readArtStyles();
  assert.equal(styles.length, 30);
  assert.equal(new Set(styles.map((style) => style.toLowerCase())).size, 30);
});

test("화풍 문구는 영어이고 글자가 그려지기 쉬운 소재를 담지 않는다", () => {
  for (const style of readArtStyles()) {
    assert.match(style, /^[\x20-\x7E]+$/, `ASCII가 아님: ${style}`);
    // The image models draw lettering as garbled shapes, so no art style may ask for it.
    assert.doesNotMatch(style, /\b(poster|typograph|lettering|calligraph|sign|text|caption|label|newspaper|comic)\b/i, `글자를 부르는 화풍: ${style}`);
  }
});

test("같은 시드는 같은 화풍을, 다른 시드는 여러 화풍을 고른다", () => {
  assert.equal(pickArtStyle(12345), pickArtStyle(12345));
  const picked = new Set(Array.from({ length: 300 }, (_, index) => pickArtStyle(index * 7919 + 13)));
  assert.ok(picked.size >= 25, `300개 시드에서 ${picked.size}가지만 나왔다`);
});

test("시드가 목록 길이를 넘어도, 음수여도, 없어도 화풍을 돌려준다", () => {
  const styles = readArtStyles();
  assert.equal(pickArtStyle(styles.length), styles[0]);
  assert.equal(pickArtStyle(-3), styles[3]);
  assert.equal(pickArtStyle(undefined), styles[0]);
  assert.equal(pickArtStyle(Number.NaN), styles[0]);
});

test("목록이 비어 있거나 없으면 예전 모습으로 돌아간다", () => {
  assert.equal(pickArtStyle(5, []), DEFAULT_ART_STYLE);
  assert.deepEqual(readArtStyles("C:/does/not/exist.json"), [DEFAULT_ART_STYLE]);
});

test("한 곡의 모든 트랙은 같은 시드라서 같은 화풍이고 곡마다 다르다", () => {
  const group = "11111111-2222-3333-4444-555555555555";
  assert.equal(pickArtStyle(coverSeed(group, 0)), pickArtStyle(coverSeed(group, 0)));
  const songs = new Set(Array.from({ length: 40 }, (_, index) => pickArtStyle(coverSeed(`group-${index}`, 0))));
  assert.ok(songs.size >= 15, `곡 40개에서 ${songs.size}가지 화풍`);
});

test("그림 프롬프트에는 뽑힌 화풍이 들어가고 없으면 예전 모습이다", () => {
  const withStyle = buildComfyPrompt("A quiet pier at dusk.", "Style: soul ballad", "thick oil painting with visible brush strokes");
  assert.match(withStyle, /Album cover artwork, thick oil painting with visible brush strokes, rich atmosphere/);
  assert.equal(withStyle.includes("cinematic painterly illustration"), false);
  assert.match(withStyle, /Scene: A quiet pier at dusk\./);
  // The no-lettering rules stay whatever the look.
  assert.match(withStyle, /no visible lettering at all/);

  assert.match(buildComfyPrompt("A pier.", "Style: x"), /Album cover artwork, cinematic painterly illustration, rich atmosphere/);
});
