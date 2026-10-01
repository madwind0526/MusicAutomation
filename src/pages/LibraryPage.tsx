import { useCallback, useEffect, useRef, useState } from "react";
import { Check, FileAudio, FolderOpen, ImagePlus, LoaderCircle, Music4, Pause, Pencil, Play, RefreshCw, Search, SlidersHorizontal, Trash2, Upload, X } from "lucide-react";
import { api } from "../api";
import type { AppSettings, GenerationJob, LibrarySong } from "../types";
import { LANGUAGE_LABELS } from "../types";

const PRIVACY_LABELS = { private: "비공개", unlisted: "일부 공개", public: "공개" } as const;

/**
 * The library reads the output folder rather than the job list, so it shows songs that were
 * generated in an earlier session and pairs each one with its -lyric.txt / -style.txt sidecars.
 */
export function LibraryPage({ focusStem = "", onFocusHandled, onJobsCreated, settings }: { focusStem?: string; onFocusHandled?: () => void; onJobsCreated?: (jobs: GenerationJob[]) => void; settings?: AppSettings }) {
  const [songs, setSongs] = useState<LibrarySong[]>([]);
  const [outputRoot, setOutputRoot] = useState("");
  const [archiveRoot, setArchiveRoot] = useState("");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pendingDelete, setPendingDelete] = useState<LibrarySong | null>(null);
  const [selected, setSelected] = useState<LibrarySong | null>(null);
  const [coverProgress, setCoverProgress] = useState("");
  // The card whose album picture is being remade right now.
  const [refreshingId, setRefreshingId] = useState("");
  // The card being uploaded to YouTube right now (one at a time: an upload takes a while).
  const [uploadingId, setUploadingId] = useState("");

  // Bumped after a picture is swapped so the player and any open video reload the rebuilt file.
  const [coverVersion, setCoverVersion] = useState(0);

  const load = useCallback(async () => {
    try {
      const library = await api.getLibrary();
      setSongs(library.songs);
      setOutputRoot(library.outputRoot);
      setArchiveRoot(library.archiveRoot ?? "");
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

  const channelFor = (song: LibrarySong) => settings?.youtubeAccounts.find((account) => account.role === song.track && account.connected);

  const uploadToYoutube = useCallback(async (song: LibrarySong) => {
    const channel = settings?.youtubeAccounts.find((account) => account.role === song.track && account.connected);
    if (!channel) return;
    const privacy = PRIVACY_LABELS[settings?.youtubePrivacyStatus ?? "private"];
    const after = settings?.afterUpload === "move" ? "올린 뒤 파일은 보관 폴더로 이동됩니다." : settings?.afterUpload === "delete" ? "올린 뒤 영상 파일은 삭제됩니다." : "올린 뒤에도 파일은 그대로 둡니다.";
    if (!window.confirm(`'${song.title}'을(를) ${LANGUAGE_LABELS[song.track]} 채널(${channel.channelName})에 올립니다.\n공개 상태: ${privacy}\n${after}\n\n올릴까요?`)) return;
    setUploadingId(song.id);
    setError("");
    setNotice("");
    try {
      const result = await api.uploadSongToYoutube(song.id);
      await load();
      setNotice(`'${song.title}' 업로드 완료 (${result.accountLabel}): ${result.url}${result.localState === "moved" ? " · 보관 폴더로 이동했습니다." : ""}${result.localError ? ` · ${result.localError}` : ""}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "YouTube에 올리지 못했습니다.");
    } finally {
      setUploadingId("");
    }
  }, [settings, load]);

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

    <p className="library-root">
      <FolderOpen size={14} /> {outputRoot || "보관함 폴더를 확인하는 중입니다..."}
      {archiveRoot && <span className="library-archive-root"><i /> 보관 폴더 {archiveRoot}</span>}
      <b>{songs.length}곡{songs.some((song) => song.archived) ? ` (보관 ${songs.filter((song) => song.archived).length})` : ""}</b>
    </p>

    {error && <p className="form-message">{error}</p>}
    {notice && <p className="form-message form-message-ok">{notice}</p>}
    {coverProgress && <p className="library-status"><LoaderCircle className="spin" /> {coverProgress}</p>}
    {loading && <p className="library-status"><LoaderCircle className="spin" /> 보관함을 불러오는 중입니다.</p>}
    {!loading && !error && songs.length === 0 && <p className="library-status">아직 저장된 음악이 없습니다. 곡을 생성하면 여기에 표시됩니다.</p>}

    <div className="library-grid">
      {visible.map((song) => <div
        key={song.id}
        className={`song-card${song.archived ? " archived" : ""}`}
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
          {song.archived && <em className="archive-badge" title={`보관 폴더로 이동됨: ${song.root}`}>보관됨</em>}
        </div>
        {song.upload
          ? <a
            className="song-card-uploaded"
            href={song.upload.url}
            target="_blank"
            rel="noreferrer"
            onClick={(event) => event.stopPropagation()}
            title={`YouTube에 올라감 · ${song.upload.accountLabel}`}
          ><Check size={12} /> 업로드됨</a>
          : song.format === "mp4" && !song.archived && <button
            type="button"
            className="song-card-upload"
            aria-label={`${song.title} YouTube 올리기`}
            title={channelFor(song) ? `${LANGUAGE_LABELS[song.track]} 채널(${channelFor(song)?.channelName})에 올리기` : `${LANGUAGE_LABELS[song.track]} 채널이 연결되어 있지 않습니다`}
            disabled={!channelFor(song) || Boolean(uploadingId) || Boolean(refreshingId) || Boolean(coverProgress)}
            onClick={(event) => {
              // The whole card opens the player, so this click must not bubble into it.
              event.stopPropagation();
              void uploadToYoutube(song);
            }}
          >{uploadingId === song.id ? <LoaderCircle className="spin" size={12} /> : <Upload size={12} />} YouTube</button>}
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
    {selected && <SongDialog song={selected} version={coverVersion} onUpdated={(id, patch) => {
      setSongs((current) => current.map((item) => (item.id === id ? { ...item, ...patch } : item)));
      setSelected((current) => (current && current.id === id ? { ...current, ...patch } : current));
    }}
      onRegenerated={(job) => {
        setSelected(null);
        onJobsCreated?.([job]);
      }} onClose={() => setSelected(null)} onCoverChanged={() => { setCoverVersion((value) => value + 1); void load(); }} />}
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

/** The album picture shown above the lyric and style in the song dialog; hidden if it cannot be read. */
function DialogCover({ song, version }: { song: LibrarySong; version: number | string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [song.id, song.modifiedAt, version]);
  if (failed) return null;
  return <img
    className="song-dialog-cover"
    src={`/api/library/thumb/${encodeURIComponent(song.id)}?v=${encodeURIComponent(`${song.modifiedAt ?? ""}-${version}`)}`}
    alt={`${song.title} 앨범 사진`}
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

function SongDialog({ song, version, onClose, onCoverChanged, onUpdated, onRegenerated }: {
  song: LibrarySong;
  version: number;
  onClose: () => void;
  onCoverChanged: () => void;
  onUpdated: (id: string, patch: Partial<Pick<LibrarySong, "title" | "lyrics" | "style">>) => void;
  onRegenerated: (job: GenerationJob) => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const [working, setWorking] = useState<"" | "cover" | "save" | "regenerate">("");
  const [message, setMessage] = useState("");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(song.title);
  const [lyricsDraft, setLyricsDraft] = useState(song.lyrics);
  const [styleDraft, setStyleDraft] = useState(song.style);

  // A song with only section tags in its lyric is an instrumental piece: SongYUE2 ignores the lyric
  // for it, so it is not offered for editing.
  const instrumental = !song.lyrics.replace(/\[[^\]]*\]/g, "").trim();
  const dirty = (!instrumental && lyricsDraft !== song.lyrics) || styleDraft !== song.style;
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;

  useEffect(() => {
    setLyricsDraft(song.lyrics);
    setStyleDraft(song.style);
  }, [song.id, song.lyrics, song.style]);

  function requestClose() {
    if (dirtyRef.current && !window.confirm("저장하지 않은 가사·스타일 변경이 있습니다. 변경을 버리고 닫을까요?")) return;
    onClose();
  }

  function startEditing() {
    setDraft(song.title);
    setMessage("");
    setEditing(true);
  }

  async function saveTitle(event: React.FormEvent) {
    event.preventDefault();
    const next = draft.trim();
    if (!next || next === song.title) {
      setEditing(false);
      return;
    }
    setWorking("save");
    try {
      const saved = await api.updateSong(song.id, { title: next });
      onUpdated(song.id, { title: saved.title });
      setEditing(false);
      setMessage("제목을 바꿨습니다.");
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "제목을 바꾸지 못했습니다.");
    } finally {
      setWorking("");
    }
  }

  // Saves only what changed; the audio file is never touched. Returns false when it did not save.
  async function saveTexts(): Promise<boolean> {
    if (!dirty) return true;
    if (!styleDraft.trim()) {
      setMessage("스타일은 비워 둘 수 없습니다.");
      return false;
    }
    const patch: { lyrics?: string; style?: string } = {};
    if (!instrumental && lyricsDraft !== song.lyrics) patch.lyrics = lyricsDraft;
    if (styleDraft !== song.style) patch.style = styleDraft;
    const saved = await api.updateSong(song.id, patch);
    onUpdated(song.id, { lyrics: saved.lyrics, style: saved.style });
    return true;
  }

  async function saveClick() {
    setWorking("save");
    setMessage("");
    try {
      if (await saveTexts()) setMessage("가사·스타일을 저장했습니다.");
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "저장하지 못했습니다.");
    } finally {
      setWorking("");
    }
  }

  async function regenerate() {
    if (!window.confirm("이 가사·스타일로 새 곡을 만듭니다. 지금 곡은 그대로 남고, 새 곡은 작업 현황에서 확인한 뒤 직접 업로드할 수 있습니다. 계속할까요?")) return;
    setWorking("regenerate");
    setMessage("");
    try {
      if (!(await saveTexts())) return;
      const { job } = await api.regenerateSong(song.id);
      onRegenerated(job);
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "노래를 다시 만들지 못했습니다.");
    } finally {
      setWorking("");
    }
  }

  async function newCover() {
    setWorking("cover");
    setMessage("");
    try {
      await api.recoverCover(song.id);
      onCoverChanged();
      setMessage("앨범 사진을 새로 만들었습니다.");
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "앨범 사진을 바꾸지 못했습니다.");
    } finally {
      setWorking("");
    }
  }

  // Focus only on open: the queue poll re-renders the page every few seconds, and re-running this
  // with the key listener would pull focus back to the close button while a title is being typed.
  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") requestClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
    // requestClose only reads refs, so it never goes stale.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onClose]);

  const busy = working !== "";

  return <div className="modal-backdrop" onClick={requestClose} role="presentation">
    <div className="song-dialog" role="dialog" aria-modal="true" aria-label={song.title} onClick={(event) => event.stopPropagation()}>
      <header>
        <div className="song-dialog-heading">
          <span className="eyebrow">{song.fileName}</span>
          {editing
            ? <form className="title-edit" onSubmit={(event) => void saveTitle(event)}>
              <input
                autoFocus
                value={draft}
                maxLength={100}
                aria-label="곡 제목"
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  // Escape cancels the edit; it must not also close the whole dialog.
                  if (event.key === "Escape") {
                    event.stopPropagation();
                    setEditing(false);
                  }
                }}
              />
              <button type="submit" className="icon-button" disabled={busy || !draft.trim()} aria-label="제목 저장" title="저장">{working === "save" ? <LoaderCircle className="spin" /> : <Check />}</button>
              <button type="button" className="icon-button" disabled={busy} onClick={() => setEditing(false)} aria-label="수정 취소" title="취소"><X /></button>
            </form>
            : <h2>
              {song.title}
              <button type="button" className="icon-button title-edit-button" onClick={startEditing} aria-label="제목 수정" title="제목 수정"><Pencil /></button>
            </h2>}
        </div>
        <button ref={closeRef} type="button" className="icon-button" onClick={requestClose} aria-label="닫기"><X /></button>
      </header>
      <AudioBar key={version} src={`${song.audioUrl}?v=${version}`} title={song.title} />
      <div className="song-dialog-body">
        {song.format === "mp4" && <DialogCover song={song} version={version} />}
        <section>
          <h3>가사 {instrumental && <em className="edit-note">연주곡은 가사를 쓰지 않습니다</em>}</h3>
          <textarea
            className="song-edit"
            value={lyricsDraft}
            disabled={instrumental || busy}
            onChange={(event) => setLyricsDraft(event.target.value)}
            spellCheck={false}
            aria-label="가사"
            placeholder="저장된 가사가 없습니다."
          />
        </section>
        <section>
          <h3>스타일</h3>
          <textarea
            className="song-edit"
            value={styleDraft}
            disabled={busy}
            onChange={(event) => setStyleDraft(event.target.value)}
            spellCheck={false}
            aria-label="스타일"
            placeholder="저장된 스타일이 없습니다."
          />
        </section>
      </div>
      <footer>
        {dirty && (
          <button type="button" className="primary-button small" disabled={busy} onClick={() => void saveClick()}>
            {working === "save" ? <LoaderCircle className="spin" size={13} /> : <Check size={13} />} 저장
          </button>
        )}
        {song.format === "mp4" && (
          <button type="button" className="ghost-button" disabled={busy} onClick={() => void newCover()}>
            {working === "cover" ? <LoaderCircle className="spin" size={13} /> : <ImagePlus size={13} />} 앨범 사진 새로 만들기
          </button>
        )}
        <button type="button" className="ghost-button" disabled={busy} onClick={() => void regenerate()}>
          {working === "regenerate" ? <LoaderCircle className="spin" size={13} /> : <Music4 size={13} />} 노래 다시 만들기
        </button>
        {message && <span className="dialog-message">{message}</span>}
        <span>{song.format.toUpperCase()}</span>
        {song.size !== null && <span>{(song.size / 1024 / 1024).toFixed(1)} MB</span>}
        {song.modifiedAt && <span>{new Date(song.modifiedAt).toLocaleString("ko-KR")}</span>}
      </footer>
    </div>
  </div>;
}
