import { JobList } from "../components/JobList";
import type { GenerationJob, SongLanguage } from "../types";

interface QueuePageProps {
  jobs: GenerationJob[];
  connectedRoles: SongLanguage[];
  notice: string;
  onCancel: (id: string) => void;
  onRetry: (id: string) => void;
  onUpload: (id: string) => void;
  onDelete: (id: string) => void;
  onOpenFolder: (id: string) => void;
  onPlay: (stem: string) => void;
}

export function QueuePage({ jobs, connectedRoles, notice, onCancel, onRetry, onUpload, onDelete, onOpenFolder, onPlay }: QueuePageProps) {
  const active = jobs.filter((job) => !["done", "failed", "cancelled"].includes(job.status));
  const totalSongs = (list: GenerationJob[]) => list.reduce((sum, job) => sum + (job.status === "done" ? job.completed : job.count), 0);
  return <section className="standard-page page-scroll"><div className="page-heading"><span className="eyebrow">GENERATION QUEUE</span><h1>작업 현황</h1><p>가사 준비부터 음원 생성, 후처리, YouTube 업로드까지 진행 상태를 확인합니다.</p></div><div className="summary-cards"><article><span>진행 중</span><strong>{active.length}</strong><small>작업</small></article><article><span>대기 중</span><strong>{totalSongs(jobs.filter((job) => job.status === "queued"))}</strong><small>곡</small></article><article><span>완료</span><strong>{totalSongs(jobs.filter((job) => job.status === "done"))}</strong><small>곡</small></article></div>{notice && <p className="form-message">{notice}</p>}<JobList jobs={jobs} connectedRoles={connectedRoles} onCancel={onCancel} onRetry={onRetry} onUpload={onUpload} onDelete={onDelete} onOpenFolder={onOpenFolder} onPlay={onPlay} /></section>;
}
