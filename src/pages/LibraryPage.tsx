import { useCallback, useEffect, useRef, useState } from "react";
import { FileAudio, FolderOpen, ImagePlus, LoaderCircle, Pause, Play, RefreshCw, Search, SlidersHorizontal, Trash2, X } from "lucide-react";
import { api } from "../api";
import type { LibrarySong } from "../types";

/**
 * The library reads the output folder rather than the job list, so it shows songs that were
 * generated in an earlier session and pairs each one with its -lyric.txt / -style.txt sidecars.
 */
export function LibraryPage({ focusStem = "", onFocusHandled }: { focusStem?: string; onFocusHandled?: () => void }) {
  const [songs, setSongs] = useState<LibrarySong[]>([]);
  const [outputRoot, setOutputRoot] = useState("");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pendingDelete, setPendingDelete] = useState<LibrarySong | null>(null);
  const [selected, setSelected] = useState<LibrarySong | null>(null);
  const [coverProgress, setCoverProgress] = useState("");
  // The card whose album picture is being remade right now.
  const [refreshingId, setRefreshingId] = useState("");
  // Bumped after a picture is swapped so the player and any open video reload the rebuilt file.
  const [coverVersion, setCoverVersion] = useState(0);

  const load = useCallback(async () => {
    try {
      const library = await api.getLibrary();
      setSongs(library.songs);
      setOutputRoot(library.outputRoot);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "보관함을 불러오지 못했습니다.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    // A song finishes generating on another screen, so the folder is re-read when the tab is
    // reopened and whenever the user comes back to the tab.
    const onVisible = () => { if (!document.hidden) void load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);

  const remove = useCallback(async (song: LibrarySong) => {
    setPendingDelete(null);
    try {
      const result = await api.deleteSong(song.id);
      setSongs((current) => current.filter((item) => item.id !== song.id));
      setSelected((current) => (current?.id === song.id ? null : current));
      setNotice(`'${song.title}' 삭제 완료: ${result.removed.join(", ")}`);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "음악을 삭제하지 못했습니다.");
    }
  }, []);

  // Opened from a queue card: show that song's player as soon as the folder has been read.
  useEffect(() => {
    if (!focusStem || loading) return;
    const match = songs.find((song) => song.stem === focusStem);
    if (match) setSelected(match);
    onFocusHandled?.();
  }, [focusStem, loading, songs, onFocusHandled]);

  const refreshCover = useCallback(async (song: LibrarySong) => {
    setRefreshingId(song.id);
    setError("");
    setNotice("");
    try {
      await api.recoverCover(song.id);
      await load();
      setNotice(`'${song.title}'의 앨범 사진을 새로 만들었습니다.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "앨범 사진을 바꾸지 못했습니다.");
    } finally {
      setRefreshingId("");
    }
  }, [load]);

  // One song at a time: ComfyUI and the web lookup are slow, and the server only rebuilds one video at once.
  const recoverAll = useCallback(async () => {
    const videos = songs.filter((song) => song.format === "mp4");
    if (!videos.length) return;
    setError("");
    setNotice("");
    let done = 0;
    const failed: string[] = [];
    for (const song of videos) {
      setCoverProgress(`앨범 사진을 바꾸는 중 ${done + 1}/${videos.length} · ${song.title}`);
      try {
        await api.recoverCover(song.id);
      } catch (cause) {
        failed.push(`${song.title}: ${cause instanceof Error ? cause.message : "실패"}`);
      }
      done += 1;
    }
    setCoverProgress("");
    setCoverVersion((value) => value + 1);
    void load();
    setNotice(`앨범 사진 교체 완료: ${videos.length - failed.length}/${videos.length}곡${failed.length ? ` (실패: ${failed.join(" / ")})` : ""}`);
  }, [songs, load]);

  const term = query.trim().toLowerCase();
  const visible = songs.filter((song) => {
    if (!term) return true;
    return [song.title, song.fileName, song.lyrics, song.style].some((value) => value.toLowerCase().includes(term));
  });

  return <section className="standard-page page-scroll library-page">
    <div className="page-heading row-heading">
      <div>
        <span className="eyebrow">MUSIC LIBRARY</span>
        <h1>음악 보관함</h1>
        <p>저장된 음악을 재생하고 가사와 스타일을 함께 확인합니다.</p>
      </div>
      <div className="library-tools">
        <label><Search /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="제목, 가사, 스타일 검색" /></label>
        <button aria-label="필터"><SlidersHorizontal /></button>
        <button type="button" className="soft-button" disabled={Boolean(coverProgress) || !songs.some((song) => song.format === "mp4")} onClick={() => void recoverAll()}>
          {coverProgress ? <LoaderCircle className="spin" /> : <ImagePlus />} 앨범 사진 전부 바꾸기
        </button>
      </div>
    </div>

    <p className="library-root"><FolderOpen size={14} /> {outputRoot || "보관함 폴더를 확인하는 중입니다..."} <b>{songs.length}곡</b></p>

    {error && <p className="form-message">{error}</p>}
    {notice && <p className="form-message form-message-ok">{notice}</p>}
    {coverProgress && <p className="library-status"><LoaderCircle className="spin" /> {coverProgress}</p>}
    {loading && <p className="library-status"><LoaderCircle className="spin" /> 보관함을 불러오는 중입니다.</p>}
    {!loading && !error && songs.length === 0 && <p className="library-status">아직 저장된 음악이 없습니다. 곡을 생성하면 여기에 표시됩니다.</p>}

    <div className="library-grid">
      {visible.map((song) => <div
        key={song.id}
        className="song-card"
        role="button"
        tabIndex={0}
        onClick={() => setSelected(song)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            setSelected(song);
          }
        }}
      >
        <div className="song-card-cover">
          {song.format === "mp4"
            ? <CoverImage song={song} busy={refreshingId === song.id} />
            : <FileAudio />}
          <span>{song.format.toUpperCase()}</span>
        </div>
        {song.format === "mp4" && <button
          type="button"
          className="song-card-refresh delete-button"
          aria-label={`${song.title} 앨범 사진 새로 만들기`}
          title="앨범 사진 새로 만들기"
          disabled={Boolean(refreshingId) || Boolean(coverProgress)}
          onClick={(event) => {
            // The whole card opens the player, so this click must not bubble into it.
            event.stopPropagation();
            void refreshCover(song);
          }}
        >{refreshingId === song.id ? <LoaderCircle className="spin" /> : <RefreshCw />}</button>}
        <button
          type="button"
          className="song-card-delete delete-button"
          aria-label={`${song.title} 삭제`}
          title="삭제"
          onClick={(event) => {
            // The whole card opens the player, so the delete click must not bubble into it.
            event.stopPropagation();
            setPendingDelete(song);
          }}
        ><Trash2 /></button>
        <div className="song-card-body">
          <h3>{song.title}</h3>
          <p className="song-card-file">{song.fileName}</p>
          <p className="song-card-excerpt">{excerpt(song.lyrics) || (song.lyrics ? "연주곡 · 가사 없음" : "가사 파일이 없습니다.")}</p>
        </div>
        <div className="song-card-foot"><span>{song.dateStamp}</span><span>#{song.serial}</span></div>
      </div>)}
    </div>

    {visible.length === 0 && !loading && songs.length > 0 && <p className="library-status">검색 결과가 없습니다.</p>}

    {pendingDelete && <DeleteDialog song={pendingDelete} onCancel={() => setPendingDelete(null)} onConfirm={() => void remove(pendingDelete)} />}
    {selected && <SongDialog song={selected} version={coverVersion} onClose={() => setSelected(null)} onCoverChanged={() => { setCoverVersion((value) => value + 1); void load(); }} />}
  </section>;
}

/** The album picture of a video song; falls back to the music icon if it cannot be read. */
function CoverImage({ song, busy }: { song: LibrarySong; busy: boolean }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [song.id, song.modifiedAt]);
  if (failed) return <FileAudio />;
  return <img
    className={`song-card-image${busy ? " song-card-image-busy" : ""}`}
    src={`/api/library/thumb/${encodeURIComponent(song.id)}?v=${encodeURIComponent(song.modifiedAt ?? "")}`}
    alt=""
    loading="lazy"
    onError={() => setFailed(true)}
  />;
}

function excerpt(text: string) {
  const line = String(text ?? "")
    .split("\n")
    .map((value) => value.trim())
    .find((value) => value && !value.startsWith("["));
  return line ? (line.length > 60 ? `${line.slice(0, 60)}...` : line) : "";
}

/** Deleting removes the audio file from disk for good, so it always asks first. */
function DeleteDialog({ song, onCancel, onConfirm }: { song: LibrarySong; onCancel: () => void; onConfirm: () => void }) {
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    confirmRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onCancel]);

  return <div className="modal-backdrop" onClick={onCancel} role="presentation">
    <div className="song-dialog song-dialog-confirm" role="alertdialog" aria-modal="true" aria-label="음악 삭제" onClick={(event) => event.stopPropagation()}>
      <header>
        <div><span className="eyebrow">DELETE</span><h2>음악을 삭제할까요?</h2></div>
        <button type="button" className="icon-button" onClick={onCancel} aria-label="닫기"><X /></button>
      </header>
      <div className="song-dialog-body">
        <p className="confirm-text">
          <b>{song.title}</b> ({song.fileName})<br />
          음악 파일과 가사·스타일 txt 파일이 출력 폴더에서 영구히 삭제됩니다.
        </p>
      </div>
      <footer>
        <p className="dialog-note">삭제한 파일은 복구할 수 없습니다.</p>
        <div className="dialog-actions">
          <button type="button" className="ghost-button" onClick={onCancel}>취소</button>
          <button ref={confirmRef} type="button" className="danger-button" onClick={onConfirm}>삭제</button>
        </div>
      </footer>
    </div>
  </div>;
}

/**
 * A custom control bar instead of <audio controls>: the native Edge control bar is painted with a
 * light system background that no stylesheet can override, so it showed up as a white plate in an
 * otherwise dark dialog.
 */
function AudioBar({ src, title }: { src: string; title: string }) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [current, setCurrent] = useState(0);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");

  const readDuration = () => {
    const audio = audioRef.current;
    if (audio && Number.isFinite(audio.duration)) setDuration(audio.duration);
  };

  // The events are wired as props on the element instead of addEventListener in an effect: a local
  // server answers so fast that the metadata can already be loaded before an effect runs, and a
  // missed loadedmetadata left the length at "--:--" for good - the bar looked stuck loading and
  // seeking never worked. The effect below only covers a song that finished loading before mount.
  useEffect(() => {
    setStatus("loading");
    setDuration(0);
    setCurrent(0);
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.error) setStatus("error");
    else if (audio.readyState >= 1) {
      readDuration();
      setStatus("ready");
    }
  }, [src]);

  const toggle = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) void audio.play().catch(() => setPlaying(false));
    else audio.pause();
  };

  const seek = (ratio: number) => {
    const audio = audioRef.current;
    if (!audio || !duration) return;
    audio.currentTime = Math.min(duration, Math.max(0, ratio * duration));
    setCurrent(audio.currentTime);
  };

  const onTrackClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width > 0) seek((event.clientX - box.left) / box.width);
  };

  const ratio = duration > 0 ? current / duration : 0;
  const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
  const label = status === "error" ? "재생할 수 없는 파일입니다" : status === "loading" ? "불러오는 중..." : title;

  return <>
    <audio
      ref={audioRef}
      src={src}
      preload="metadata"
      onPlay={() => setPlaying(true)}
      onPause={() => setPlaying(false)}
      onLoadedMetadata={() => { readDuration(); setStatus((current) => (current === "error" ? current : "ready")); }}
      onDurationChange={readDuration}
      onTimeUpdate={(event) => setCurrent(event.currentTarget.currentTime)}
      onCanPlay={() => setStatus("ready")}
      onPlaying={() => setStatus("ready")}
      onWaiting={() => setStatus("loading")}
      onError={() => { setStatus("error"); setPlaying(false); }}
      onEnded={() => { setPlaying(false); setCurrent(0); }}
    />
    <div className="song-player">
      <button type="button" className="player-button" onClick={toggle} aria-label={playing ? "일시정지" : "재생"} disabled={status === "error"}>
        {playing ? <Pause className="player-icon" /> : <Play className="player-icon" />}
      </button>
      <span className="player-time">{clock(current)}</span>
      <div className="player-track" onClick={onTrackClick} role="presentation">
        <div className="player-track-fill" style={{ width: `${ratio * 100}%` }} />
      </div>
      <span className="player-time">{duration ? clock(duration) : "--:--"}</span>
      <span className={`player-title${status === "error" ? " player-title-error" : ""}`}>{label}</span>
    </div>
  </>;
}

function SongDialog({ song, version, onClose, onCoverChanged }: { song: LibrarySong; version: number; onClose: () => void; onCoverChanged: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState("");

  async function newCover() {
    setWorking(true);
    setMessage("");
    try {
      await api.recoverCover(song.id);
      onCoverChanged();
      setMessage("앨범 사진을 새로 만들었습니다.");
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "앨범 사진을 바꾸지 못했습니다.");
    } finally {
      setWorking(false);
    }
  }

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return <div className="modal-backdrop" onClick={onClose} role="presentation">
    <div className="song-dialog" role="dialog" aria-modal="true" aria-label={song.title} onClick={(event) => event.stopPropagation()}>
      <header>
        <div><span className="eyebrow">{song.fileName}</span><h2>{song.title}</h2></div>
        <button ref={closeRef} type="button" className="icon-button" onClick={onClose} aria-label="닫기"><X /></button>
      </header>
      <AudioBar key={version} src={`${song.audioUrl}?v=${version}`} title={song.title} />
      <div className="song-dialog-body">
        <section><h3>가사</h3><pre className="song-text">{song.lyrics || "저장된 가사가 없습니다."}</pre></section>
        <section><h3>스타일</h3><pre className="song-text">{song.style || "저장된 스타일이 없습니다."}</pre></section>
      </div>
      <footer>
        {song.format === "mp4" && (
          <button type="button" className="ghost-button" disabled={working} onClick={() => void newCover()}>
            {working ? <LoaderCircle className="spin" size={13} /> : <ImagePlus size={13} />} 앨범 사진 새로 만들기
          </button>
        )}
        {message && <span>{message}</span>}
        <span>{song.format.toUpperCase()}</span>
        {song.size !== null && <span>{(song.size / 1024 / 1024).toFixed(1)} MB</span>}
        {song.modifiedAt && <span>{new Date(song.modifiedAt).toLocaleString("ko-KR")}</span>}
      </footer>
    </div>
  </div>;
}
