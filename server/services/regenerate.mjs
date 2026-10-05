const KANA = /[぀-ヿ]/;
const HANGUL = /[가-힣]/;
const HAN = /[一-鿿]/;

/** A song with nothing but section tags in its lyric is an instrumental piece. */
export function isInstrumentalSong(song) {
  return !String(song.lyrics ?? "").replace(/\[[^\]]*\]/g, "").trim();
}

/**
 * The library only keeps a song's files, not which track it was made for, so it is read back from
 * the lyric: no words is the instrumental track, then Japanese (kana), Korean (hangul), Chinese (Han letters
 * with neither), and English otherwise.
 */
export function detectTrack(song) {
  if (isInstrumentalSong(song)) return "inst";
  if (KANA.test(song.lyrics)) return "ja";
  if (HANGUL.test(song.lyrics)) return "ko";
  if (HAN.test(song.lyrics)) return "zh";
  return "en";
}

/**
 * A new generation request from an existing library song, so its (possibly edited) lyric and style
 * can be rendered again. It is marked noUpload: the user listens first and presses upload on the
 * job card, instead of the new take going straight to a public channel next to the old one.
 */
export function buildRegenerationRequest(song, { outputRoot, instrumentalLora }) {
  const instrumental = isInstrumentalSong(song);
  const track = detectTrack(song);
  return {
    title: song.title,
    lyric: instrumental ? "[Instrumental]" : song.lyrics,
    style: song.style,
    mode: instrumental ? "instrumental" : "melody",
    ...(instrumental ? { instrumentalLora } : {}),
    count: 1,
    aiPolish: true,
    postprocess: true,
    postprocessPreset: "mastering-1",
    outputFormat: ["wav", "mp3", "mp4"].includes(song.format) ? song.format : "mp4",
    outputRoot,
    meta: { language: track, noUpload: true, regeneratedFrom: song.id },
  };
}
