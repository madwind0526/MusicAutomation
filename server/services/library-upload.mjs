import { SongYueError } from "../songyue/errors.mjs";
import { applyAfterUpload } from "./after-upload.mjs";
import { detectTrack, isInstrumentalSong } from "./regenerate.mjs";
import { accountForRole } from "./settings.mjs";
import { isYouTubeVideoFile } from "./youtube.mjs";

export const TRACK_LABELS = Object.freeze({ ko: "한국어", en: "영어", ja: "일본어", zh: "중국어", inst: "악기만" });

// YouTube refuses a video whose tags run past 500 characters in all (and a tag is meant to be short). A style
// prompt is a whole paragraph, so only its genre - the words before the first comma or " with " - becomes a tag.
const TAG_MAX_CHARS = 30;
const TAGS_MAX_TOTAL = 400;

function cut(text, max) {
  const value = String(text).replace(/[<>]/g, "").replace(/\s+/g, " ").trim();
  if (value.length <= max) return value;
  const head = value.slice(0, max);
  const space = head.lastIndexOf(" ");
  return (space > max * 0.5 ? head.slice(0, space) : head).trim();
}

export function styleTags(style, instrumental) {
  const first = String(style ?? "").replace(/^\s*Style\s*:\s*/i, "").split(",")[0].split(/\s+with\s+/i)[0];
  const tags = [];
  let total = 0;
  for (const tag of [cut(first, TAG_MAX_CHARS), instrumental ? "instrumental" : "melody"]) {
    if (!tag || tags.some((item) => item.toLowerCase() === tag.toLowerCase())) continue;
    if (total + tag.length > TAGS_MAX_TOTAL) break;
    tags.push(tag);
    total += tag.length + 1;
  }
  return tags;
}

/** What is shown on YouTube for a song: its title, its lyric as the description (none for an instrumental) and tags. */
export function youtubeMetadata({ title, lyrics, style, instrumental }) {
  const name = title || "Music Automation";
  return {
    title: name,
    // An instrumental's lyric is only a template of section markers, which would be the whole description.
    description: instrumental ? `${name}\n\nMusic Automation 연주곡` : [name, "", lyrics].filter(Boolean).join("\n"),
    tags: styleTags(style, instrumental),
  };
}

function refuse(message, code, status) {
  return new SongYueError(message, { code, status });
}

/**
 * Uploads one library song to the channel of its track - Korean, English, Japanese or instrumental,
 * read back from its lyric - and, once it is really on YouTube, moves it to the archive folder the
 * same way an automatic upload does. Anything that stops it (not a video, already uploaded, no channel
 * linked for the track) is refused before a single byte is sent.
 */
export async function uploadLibrarySong({ song, settings, uploader, registry, applyMove = applyAfterUpload }) {
  if (!isYouTubeVideoFile(song.path)) throw refuse("MP4 영상만 YouTube에 올릴 수 있습니다.", "SONG_NOT_VIDEO", 400);
  const known = await registry.get(song.stem);
  if (known?.videoId) throw refuse("이미 YouTube에 올린 곡입니다.", "ALREADY_UPLOADED", 409);

  const track = detectTrack(song);
  const account = accountForRole(settings, track);
  if (!account) {
    throw refuse(`${TRACK_LABELS[track]} 채널이 연결되어 있지 않습니다. 설정에서 먼저 연결해 주세요.`, "CHANNEL_NOT_LINKED", 409);
  }

  const video = await uploader.uploadFile({
    account,
    filePath: song.path,
    ...youtubeMetadata({ title: song.title, lyrics: song.lyrics, style: song.style, instrumental: isInstrumentalSong(song) }),
    privacyStatus: settings.youtube.privacyStatus,
    aiDisclosure: settings.youtube.aiDisclosure,
    notifySubscribers: settings.youtube.notifySubscribers,
  });
  if (!video?.id) throw refuse("YouTube가 영상 번호를 돌려주지 않았습니다.", "YOUTUBE_NO_VIDEO_ID", 502);
  // A playlist that cannot be reached only costs the playlist entry; the upload itself already succeeded.
  const playlist = (await uploader.addUploadedToPlaylist?.({ account, videoId: video.id })) ?? { error: "" };

  const info = {
    videoId: video.id,
    url: `https://www.youtube.com/watch?v=${video.id}`,
    accountId: account.id,
    accountLabel: account.label,
    role: track,
    title: song.title,
    uploadedAt: new Date().toISOString(),
  };
  // Recorded before the move: the video is public from here on, whatever happens to the local files.
  await registry.record(song.stem, info);

  const local = { path: song.path, folder: song.root };
  await applyMove(local, { ...settings.youtube, title: song.title });
  return { ...info, track, playlistError: playlist.error, localState: local.localState ?? "kept", localError: local.localError ?? "", path: local.path };
}
