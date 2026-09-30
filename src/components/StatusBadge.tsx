import type { JobStatus } from "../types";

const labels: Record<JobStatus, string> = {
  queued: "대기 중",
  writing: "가사 생성",
  generating: "음원 생성",
  processing: "후처리",
  uploading: "업로드",
  done: "완료",
  failed: "실패",
  cancelled: "취소됨",
};

export function StatusBadge({ status }: { status: JobStatus }) {
  return <span className={`status-badge status-${status}`}>{labels[status]}</span>;
}
