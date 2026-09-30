import { CirclePlay, FolderOpen, MoreHorizontal, Music2, RotateCw, Upload, X } from "lucide-react";
import type { GenerationJob } from "../types";
import { StatusBadge } from "./StatusBadge";

function formatTime(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("ko-KR", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

const CANCELLABLE_STATUSES = new Set(["queued", "writing", "generating", "processing", "uploading"]);

interface JobListProps {
  jobs: GenerationJob[];
  compact?: boolean;
  onCancel?: (id: string) => void;
  onRetry?: (id: string) => void;
}

export function JobList({ jobs, compact = false, onCancel, onRetry }: JobListProps) {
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
      {jobs.map((job, index) => {
        const finished = job.status === "done" || job.status === "failed" || job.status === "cancelled";
        const cancellable = CANCELLABLE_STATUSES.has(job.status);
        const unit = job.count > 1 ? ` · ${job.completed}/${job.count}곡` : "";
        return (
          <article className="job-card" key={job.id}>
            <div className="album-art"><Music2 size={22} /><span>{String(index + 1).padStart(2, "0")}</span></div>
            <div className="job-main">
              <div className="job-heading">
                <div>
                  <h3>{job.title}</h3>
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
                <p className="job-result">
                  {job.uploads > 0
                    ? `${job.uploads}곡 업로드 완료 · ${job.accountName}`
                    : `${job.completed}곡 로컬 폴더에 저장됨`}
                </p>
              )}
            </div>
            <div className="job-actions">
              {job.status === "done" && <button title="재생" aria-label={`${job.title} 재생`}><CirclePlay /></button>}
              {(job.status === "failed" || job.status === "cancelled") && (
                <button title="다시 시도" aria-label={`${job.title} 다시 시도`} onClick={() => onRetry?.(job.id)}><RotateCw /></button>
              )}
              {cancellable && (
                <button title="취소" aria-label={`${job.title} 취소`} onClick={() => onCancel?.(job.id)}><X /></button>
              )}
              <button title="폴더 열기" aria-label={`${job.title} 폴더 열기`}><FolderOpen /></button>
              {job.status === "done" && job.uploads === 0 && <button title="YouTube 업로드" aria-label={`${job.title} YouTube 업로드`}><Upload /></button>}
              <button title="더 보기" aria-label={`${job.title} 더 보기`}><MoreHorizontal /></button>
            </div>
          </article>
        );
      })}
    </div>
  );
}
