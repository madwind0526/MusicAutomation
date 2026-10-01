import { useState } from "react";
import { CirclePlay, FolderOpen, MoreHorizontal, Music2, RotateCw, Trash2, Upload, X } from "lucide-react";
import type { GenerationJob, SongLanguage } from "../types";
import { LANGUAGE_LABELS } from "../types";
import { StatusBadge } from "./StatusBadge";

function formatTime(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("ko-KR", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

const COVER_LABELS = { web: "웹 사진", comfy: "ComfyUI 그림", graphic: "그래픽" } as const;

const CANCELLABLE_STATUSES = new Set(["queued", "writing", "generating", "processing", "uploading"]);

interface JobListProps {
  jobs: GenerationJob[];
  compact?: boolean;
  /** Tracks that have a YouTube channel linked; only those can be uploaded from a card. */
  connectedRoles?: SongLanguage[];
  onCancel?: (id: string) => void;
  onRetry?: (id: string) => void;
  onUpload?: (id: string) => void;
  onDelete?: (id: string) => void;
  onOpenFolder?: (id: string) => void;
  onPlay?: (stem: string) => void;
}

export function JobList({ jobs, compact = false, ...actions }: JobListProps) {
  if (!jobs.length) {
    return (
      <div className="empty-state">
        <span className="empty-icon"><Music2 /></span>
        <h3>아직 생성된 음악이 없습니다</h3>
        <p>새 음악 만들기에서 첫 번째 자동화 작업을 시작해 보세요.</p>
      </div>
    );
  }

  return (
    <div className={`job-list ${compact ? "compact" : ""}`}>
      {jobs.map((job, index) => <JobCard key={job.id} job={job} index={index} {...actions} />)}
    </div>
  );
}

function JobCard({ job, index, connectedRoles = [], onCancel, onRetry, onUpload, onDelete, onOpenFolder, onPlay }: { job: GenerationJob; index: number } & Omit<JobListProps, "jobs" | "compact">) {
  const [open, setOpen] = useState(false);
  const finished = job.status === "done" || job.status === "failed" || job.status === "cancelled";
  const cancellable = CANCELLABLE_STATUSES.has(job.status);
  const unit = job.count > 1 ? ` · ${job.completed}/${job.count}곡` : "";
  const notUploaded = job.songs.filter((song) => !song.videoId);
  // YouTube takes video only, and mp4 is the only video this app renders.
  const isVideo = job.format === "mp4";
  const canUpload = finished && isVideo && notUploaded.length > 0 && job.language !== null && connectedRoles.includes(job.language);
  // A deleted song is gone from the library; a moved one is still listed there, marked as archived.
  const firstStem = job.songs.find((song) => song.stem && song.localState !== "deleted")?.stem;
  const uploadFailed = job.songs.some((song) => song.uploadError);

  return (
    <article className="job-card-wrap">
      <div className="job-card">
        <div className="album-art"><Music2 size={22} /><span>{String(index + 1).padStart(2, "0")}</span></div>
        <div className="job-main">
          <div className="job-heading">
            <div>
              <h3>
                {job.language && <span className={`track-badge track-${job.language}`}>{LANGUAGE_LABELS[job.language]}</span>}
                {job.title}
              </h3>
              <p>{formatTime(job.createdAt)} · {job.format.toUpperCase()} · {job.mode === "instrumental" ? "연주곡" : "보컬 곡"}{unit}</p>
            </div>
            <StatusBadge status={job.status} />
          </div>
          {!finished ? (
            <div className="job-progress"><div className="progress-track"><i style={{ width: `${job.progress}%` }} /></div><b>{job.progress}%</b></div>
          ) : job.status === "failed" ? (
            <p className="job-result error">{job.error || "작업이 실패했습니다."}</p>
          ) : job.status === "cancelled" ? (
            <p className="job-result">{job.error || "작업이 취소되었습니다."}</p>
          ) : (
            <p className={`job-result${uploadFailed ? " error" : ""}`}>
              {job.uploads > 0
                ? `${job.uploads}/${job.songs.length}곡 업로드 완료 · ${job.accountName}`
                : uploadFailed
                  ? "업로드에 실패한 곡이 있습니다. 상세에서 사유를 확인하세요."
                  : `${job.completed}곡 로컬 폴더에 저장됨`}
            </p>
          )}
        </div>
        <div className="job-actions">
          {job.status === "done" && firstStem && <button title="재생" aria-label={`${job.title} 재생`} onClick={() => onPlay?.(firstStem)}><CirclePlay /></button>}
          {(job.status === "failed" || job.status === "cancelled") && (
            <button title="다시 시도" aria-label={`${job.title} 다시 시도`} onClick={() => onRetry?.(job.id)}><RotateCw /></button>
          )}
          {cancellable && (
            <button title="취소" aria-label={`${job.title} 취소`} onClick={() => onCancel?.(job.id)}><X /></button>
          )}
          <button title="폴더 열기" aria-label={`${job.title} 폴더 열기`} disabled={job.songs.length === 0} onClick={() => onOpenFolder?.(job.id)}><FolderOpen /></button>
          {canUpload && (
            <button title={uploadFailed ? "업로드 다시 시도" : "YouTube 업로드"} aria-label={`${job.title} YouTube 업로드`} onClick={() => onUpload?.(job.id)}><Upload /></button>
          )}
          <button title="자세히 보기" aria-label={`${job.title} 자세히 보기`} aria-expanded={open} onClick={() => setOpen((value) => !value)}><MoreHorizontal /></button>
        </div>
      </div>
      {open && (
        <div className="job-detail">
          {job.songs.length === 0 ? <p className="job-detail-empty">아직 완성된 곡이 없습니다.</p> : (
            <ul>
              {job.songs.map((song) => (
                <li key={song.sequence}>
                  <span className="job-detail-name">#{song.sequence} {song.fileName}</span>
                  {song.videoId
                    ? <a href={song.url} target="_blank" rel="noreferrer">YouTube에서 보기 · {song.accountName}</a>
                    : song.uploadError
                      ? <span className="job-detail-error">업로드 실패: {song.uploadError}</span>
                      : <span className="job-detail-muted">{isVideo ? "업로드 안 됨" : "MP4가 아니어서 업로드하지 않음"}</span>}
                  {song.coverSource && <span className="job-detail-muted">앨범 사진: {COVER_LABELS[song.coverSource]}</span>}
                  {song.localState === "moved" && <span className="job-detail-muted">로컬 파일 이동됨: {song.path}</span>}
                  {song.localState === "deleted" && <span className="job-detail-muted">로컬 파일 삭제됨</span>}
                  {song.localError && <span className="job-detail-error">{song.localError}</span>}
                  {song.warnings.length > 0 && <span className="job-detail-muted">경고: {song.warnings.join(", ")}</span>}
                </li>
              ))}
            </ul>
          )}
          {finished && (
            <button type="button" className="ghost-button job-detail-delete" onClick={() => onDelete?.(job.id)}><Trash2 size={13} /> 목록에서 지우기</button>
          )}
        </div>
      )}
    </article>
  );
}
