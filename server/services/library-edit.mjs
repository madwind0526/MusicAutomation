import { SongYueError } from "../songyue/errors.mjs";
import { writeSongSidecars } from "../songyue/sidecar.mjs";
import { readLibrary } from "./library.mjs";

export const MAX_TITLE_LENGTH = 100;
export const MAX_LYRICS_LENGTH = 20000;
export const MAX_STYLE_LENGTH = 2000;

function invalid(message, code) {
  return new SongYueError(message, { code, status: 400 });
}

/**
 * Edits what a library song is made of: its title, its lyric and its style. Only the small text
 * files and the title index change - the audio is never touched, and a video already on YouTube
 * keeps what it was uploaded with. Anything not passed stays as it was.
 */
export async function updateLibrarySong({ outputRoot, id, title, lyrics, style }) {
  const { songs } = await readLibrary({ outputRoot });
  const song = songs.find((item) => item.id === id);
  if (!song) throw new SongYueError("해당 음악을 찾을 수 없습니다.", { code: "SONG_NOT_FOUND", status: 404 });

  const next = { title: song.title, lyrics: song.lyrics, style: song.style };

  if (title !== undefined) {
    const clean = String(title ?? "").replace(/\s+/g, " ").trim();
    if (!clean) throw invalid("제목을 입력해 주세요.", "TITLE_REQUIRED");
    if (clean.length > MAX_TITLE_LENGTH) throw invalid(`제목은 ${MAX_TITLE_LENGTH}자 이하로 입력해 주세요.`, "TITLE_TOO_LONG");
    next.title = clean;
  }
  if (style !== undefined) {
    const clean = String(style ?? "").trim();
    if (!clean) throw invalid("스타일을 입력해 주세요.", "STYLE_REQUIRED");
    if (clean.length > MAX_STYLE_LENGTH) throw invalid(`스타일은 ${MAX_STYLE_LENGTH}자 이하로 입력해 주세요.`, "STYLE_TOO_LONG");
    next.style = clean;
  }
  if (lyrics !== undefined) {
    const clean = String(lyrics ?? "").trim();
    if (clean.length > MAX_LYRICS_LENGTH) throw invalid(`가사는 ${MAX_LYRICS_LENGTH}자 이하로 입력해 주세요.`, "LYRICS_TOO_LONG");
    next.lyrics = clean;
  }

  await writeSongSidecars({ folder: outputRoot, stem: song.stem, lyric: next.lyrics, style: next.style, title: next.title });
  return { id: song.id, ...next };
}
