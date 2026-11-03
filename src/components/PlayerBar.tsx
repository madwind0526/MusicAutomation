import { useEffect, useRef, useState } from "react";
import { FileAudio, Pause, Play, RotateCcw, RotateCw, SkipBack, SkipForward, Volume2, VolumeX, X } from "lucide-react";
import type { LibrarySong } from "../types";
import { LANGUAGE_LABELS } from "../types";

export interface PlayerRequest {
  queue: LibrarySong[];
  index: number;
  /** Bumped for every explicit "play this" so the same song can be started again. */
  token: number;
}

const VOLUME_KEY = "music-automation:player-volume";

function readVolume() {
  try {
    const raw = window.localStorage.getItem(VOLUME_KEY);
    if (raw === null) return 1;
    const saved = Number(raw);
    return Number.isFinite(saved) && saved >= 0 && saved <= 1 ? saved : 1;
  } catch {
    return 1;
  }
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

/**
 * The footer player: one audio element for the whole app, so a song keeps playing while the page changes.
 * The queue is the list the song was started from, and the next song plays when one ends. As in the player
 * of SongYUE2 it shows the album picture and the title on the left, the transport buttons and a seek bar
 * with both times in the middle, and the volume on the right.
 */
export function PlayerBar({ request, audioRef, version, onIndexChange, onPlayingChange, onClose }: {
  request: PlayerRequest;
  audioRef: React.RefObject<HTMLAudioElement | null>;
  /** Changes when the song file was rebuilt (a new album picture), so the audio is read again. */
  version: number;
  onIndexChange: (index: number) => void;
  onPlayingChange: (playing: boolean) => void;
  onClose: () => void;
}) {
  const song = request.queue[request.index];
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [current, setCurrent] = useState(0);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [volume, setVolume] = useState(readVolume);
  const [pictureFailed, setPictureFailed] = useState(false);
  // Dragging the seek bar must not fight the time updates that keep arriving from the audio element.
  const [scrubbing, setScrubbing] = useState(false);

  const src = `${song.audioUrl}?v=${version}`;

  const readDuration = () => {
    const audio = audioRef.current;
    if (audio && Number.isFinite(audio.duration)) setDuration(audio.duration);
  };

  // A new song (or an explicit request for the same one) starts playing: the click that asked for it is the
  // user gesture the browser needs. The events are props on the element for the same reason as in the old
  // popup player: a local server answers so fast that the metadata can be loaded before an effect runs.
  useEffect(() => {
    setStatus("loading");
    setDuration(0);
    setCurrent(0);
    setPictureFailed(false);
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.error) setStatus("error");
    else if (audio.readyState >= 1) {
      readDuration();
      setStatus("ready");
    }
    void audio.play().catch(() => setPlaying(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [song.id, request.token, version]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = volume;
    try {
      window.localStorage.setItem(VOLUME_KEY, String(volume));
    } catch {
      // Not being able to remember the volume is harmless.
    }
  }, [volume, audioRef]);

  useEffect(() => onPlayingChange(playing), [playing, onPlayingChange]);

  const toggle = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) void audio.play().catch(() => setPlaying(false));
    else audio.pause();
  };

  const seekTo = (seconds: number) => {
    const audio = audioRef.current;
    if (!audio || !duration) return;
    audio.currentTime = Math.min(duration, Math.max(0, seconds));
    setCurrent(audio.currentTime);
  };

  const skip = (delta: number) => seekTo((audioRef.current?.currentTime ?? 0) + delta);

  const hasPrevious = request.index > 0;
  const hasNext = request.index < request.queue.length - 1;
  const label = status === "error" ? "재생할 수 없는 파일입니다" : song.title;
  const progress = duration > 0 ? (current / duration) * 100 : 0;

  return <footer className="footer-player" aria-label="음악 플레이어">
    <audio
      ref={audioRef}
      src={src}
      preload="metadata"
      onPlay={() => setPlaying(true)}
      onPause={() => setPlaying(false)}
      onLoadedMetadata={() => { readDuration(); setStatus((now) => (now === "error" ? now : "ready")); }}
      onDurationChange={readDuration}
      onTimeUpdate={(event) => { if (!scrubbing) setCurrent(event.currentTarget.currentTime); }}
      onCanPlay={() => setStatus("ready")}
      onPlaying={() => setStatus("ready")}
      onWaiting={() => setStatus("loading")}
      onError={() => { setStatus("error"); setPlaying(false); }}
      onEnded={() => {
        setPlaying(false);
        setCurrent(0);
        if (hasNext) onIndexChange(request.index + 1);
      }}
    />

    <div className="footer-player-song">
      <div className="footer-player-art">
        {song.format === "mp4" && !pictureFailed
          ? <img src={`/api/library/thumb/${encodeURIComponent(song.id)}?v=${encodeURIComponent(`${song.modifiedAt ?? ""}-${version}`)}`} alt="" onError={() => setPictureFailed(true)} />
          : <FileAudio />}
      </div>
      <div className="footer-player-copy">
        <strong title={song.title}>{label}</strong>
        <span>{LANGUAGE_LABELS[song.track]} · {song.fileName}{status === "loading" ? " · 불러오는 중..." : ""}</span>
      </div>
    </div>

    <div className="footer-player-center">
      <div className="footer-player-buttons">
        <button type="button" onClick={() => onIndexChange(request.index - 1)} disabled={!hasPrevious} aria-label="이전 곡" title="이전 곡"><SkipBack /></button>
        <button type="button" className="footer-player-skip" onClick={() => skip(-10)} disabled={!duration} aria-label="10초 뒤로" title="10초 뒤로"><RotateCcw /><i>10</i></button>
        <button type="button" className="footer-player-play" onClick={toggle} disabled={status === "error"} aria-label={playing ? "일시정지" : "재생"} title={playing ? "일시정지" : "재생"}>
          {playing ? <Pause /> : <Play />}
        </button>
        <button type="button" className="footer-player-skip" onClick={() => skip(10)} disabled={!duration} aria-label="10초 앞으로" title="10초 앞으로"><RotateCw /><i>10</i></button>
        <button type="button" onClick={() => onIndexChange(request.index + 1)} disabled={!hasNext} aria-label="다음 곡" title="다음 곡"><SkipForward /></button>
      </div>
      <div className="footer-player-seek">
        <span className="footer-player-time">{clock(current)}</span>
        <input
          type="range"
          className="footer-player-range"
          min={0}
          max={duration || 0}
          step={0.1}
          value={Math.min(current, duration || 0)}
          disabled={!duration}
          aria-label="재생 위치"
          style={{ ["--progress" as string]: `${progress}%` }}
          onPointerDown={() => setScrubbing(true)}
          onPointerUp={() => setScrubbing(false)}
          onPointerCancel={() => setScrubbing(false)}
          onChange={(event) => seekTo(Number(event.target.value))}
        />
        <span className="footer-player-time">{duration ? clock(duration) : "--:--"}</span>
      </div>
    </div>

    <div className="footer-player-side">
      <button type="button" onClick={() => setVolume((now) => (now === 0 ? 1 : 0))} aria-label={volume === 0 ? "소리 켜기" : "음소거"} title={volume === 0 ? "소리 켜기" : "음소거"}>
        {volume === 0 ? <VolumeX /> : <Volume2 />}
      </button>
      <input
        type="range"
        className="footer-player-range footer-player-volume"
        min={0}
        max={1}
        step={0.05}
        value={volume}
        aria-label="볼륨"
        style={{ ["--progress" as string]: `${volume * 100}%` }}
        onChange={(event) => setVolume(Number(event.target.value))}
      />
      <button type="button" onClick={onClose} aria-label="플레이어 닫기" title="플레이어 닫기"><X /></button>
    </div>
  </footer>;
}
