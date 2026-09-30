import { CirclePlay, FolderOpen, MoreHorizontal, Music2, RotateCw, Upload } from "lucide-react";
import type { GenerationJob } from "../types";
import { StatusBadge } from "./StatusBadge";

function formatTime(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("ko-KR", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export function JobList({ jobs, compact = false }: { jobs: GenerationJob[]; compact?: boolean }) {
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
        const finished = job.status === "done" || job.status === "failed";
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
              {job.status === "failed" && <button title="다시 시도" aria-label={`${job.title} 다시 시도`}><RotateCw /></button>}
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
