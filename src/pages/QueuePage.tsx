import { useEffect, useRef, useState } from "react";
import { LoaderCircle, RefreshCw, RotateCw, Search, SlidersHorizontal, Trash2 } from "lucide-react";
import { FilterGroup } from "../components/FilterGroup";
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
  onRefresh: () => Promise<void> | void;
  onClearFinished: () => void;
  onRetryFailed: () => void;
}

const FINISHED = ["done", "failed", "cancelled"];

const STATUS_FILTERS = [
  { value: "all", label: "전체" },
  { value: "active", label: "진행 중" },
  { value: "done", label: "완료" },
  { value: "failed", label: "실패" },
  { value: "cancelled", label: "취소" },
] as const;
type StatusFilter = (typeof STATUS_FILTERS)[number]["value"];

const TRACK_FILTERS = [
  { value: "all", label: "전체" },
  { value: "ko", label: "한국어" },
  { value: "en", label: "영어" },
  { value: "ja", label: "일본어" },
  { value: "zh", label: "중국어" },
  { value: "inst", label: "악기만" },
] as const;
type TrackFilter = (typeof TRACK_FILTERS)[number]["value"];

export function QueuePage({ jobs, connectedRoles, notice, onCancel, onRetry, onUpload, onDelete, onOpenFolder, onPlay, onRefresh, onClearFinished, onRetryFailed }: QueuePageProps) {
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [trackFilter, setTrackFilter] = useState<TrackFilter>("all");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const active = jobs.filter((job) => !FINISHED.includes(job.status));
  const finished = jobs.filter((job) => FINISHED.includes(job.status));
  const failed = jobs.filter((job) => job.status === "failed");
  const totalSongs = (list: GenerationJob[]) => list.reduce((sum, job) => sum + (job.status === "done" ? job.completed : job.count), 0);

  const term = query.trim().toLowerCase();
  const activeFilterCount = (statusFilter !== "all" ? 1 : 0) + (trackFilter !== "all" ? 1 : 0);
  const visible = jobs.filter((job) => {
    if (statusFilter === "active" && FINISHED.includes(job.status)) return false;
    if (statusFilter !== "all" && statusFilter !== "active" && job.status !== statusFilter) return false;
    if (trackFilter !== "all" && job.language !== trackFilter) return false;
    if (!term) return true;
    return [job.title, job.error, ...job.songs.map((song) => song.fileName)].some((value) => String(value ?? "").toLowerCase().includes(term));
  });

  function resetFilters() {
    setStatusFilter("all");
    setTrackFilter("all");
  }

  async function refresh() {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  }

  // The filter panel is a popover: clicking elsewhere or pressing Escape closes it.
  const filterAnchor = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!filtersOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!filterAnchor.current?.contains(event.target as Node)) setFiltersOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFiltersOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [filtersOpen]);

  return <section className="standard-page page-scroll">
    <div className="page-heading row-heading">
      <div>
        <span className="eyebrow">GENERATION QUEUE</span>
        <h1>작업 현황</h1>
        <p>가사 준비부터 음원 생성, 후처리, YouTube 업로드까지 진행 상태를 확인합니다.</p>
      </div>
      <div className="library-tools">
        <label><Search /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="제목, 오류 검색" /></label>
        <div className="filter-anchor" ref={filterAnchor}>
          <button
            type="button"
            className={filtersOpen || activeFilterCount ? "active" : ""}
            aria-label="필터"
            aria-expanded={filtersOpen}
            title={activeFilterCount ? `필터 ${activeFilterCount}개 적용 중` : "필터"}
            onClick={() => setFiltersOpen((open) => !open)}
          >
            <SlidersHorizontal />
            {activeFilterCount > 0 && <b className="filter-badge">{activeFilterCount}</b>}
          </button>
          {filtersOpen && <div className="filter-panel" role="group" aria-label="작업 필터">
            <FilterGroup label="상태" options={STATUS_FILTERS} value={statusFilter} onChange={setStatusFilter} />
            <FilterGroup label="트랙" options={TRACK_FILTERS} value={trackFilter} onChange={setTrackFilter} />
            <div className="filter-panel-footer">
              <span>{jobs.length}개 중 {visible.length}개</span>
              <button type="button" className="ghost-button" disabled={!activeFilterCount} onClick={resetFilters}>필터 초기화</button>
            </div>
          </div>}
        </div>
        <button type="button" aria-label="작업 새로 고침" title="작업 새로 고침" disabled={refreshing} onClick={() => void refresh()}>
          {refreshing ? <LoaderCircle className="spin" /> : <RefreshCw />}
        </button>
        <button type="button" aria-label="실패한 작업 다시 실행" title={failed.length ? `실패한 작업 ${failed.length}개 다시 실행` : "실패한 작업이 없습니다"} disabled={failed.length === 0} onClick={onRetryFailed}>
          <RotateCw />
          {failed.length > 0 && <b className="filter-badge">{failed.length}</b>}
        </button>
        {confirmClear
          ? <span className="clear-confirm">끝난 작업 {finished.length}개를 목록에서만 지웁니다. 곡은 그대로입니다. <button type="button" className="soft-button" onClick={() => { setConfirmClear(false); onClearFinished(); }}>지우기</button><button type="button" className="ghost-button" onClick={() => setConfirmClear(false)}>취소</button></span>
          : <button type="button" className="soft-button" disabled={finished.length === 0} onClick={() => setConfirmClear(true)}><Trash2 /> 목록 비우기</button>}
      </div>
    </div>
    <div className="summary-cards"><article><span>진행 중</span><strong>{active.length}</strong><small>작업</small></article><article><span>대기 중</span><strong>{totalSongs(jobs.filter((job) => job.status === "queued"))}</strong><small>곡</small></article><article><span>완료</span><strong>{totalSongs(jobs.filter((job) => job.status === "done"))}</strong><small>곡</small></article></div>
    {notice && <p className="form-message">{notice}</p>}
    {jobs.length > 0 && visible.length === 0
      ? <p className="library-status">조건에 맞는 작업이 없습니다.</p>
      : <JobList jobs={visible} connectedRoles={connectedRoles} onCancel={onCancel} onRetry={onRetry} onUpload={onUpload} onDelete={onDelete} onOpenFolder={onOpenFolder} onPlay={onPlay} />}
  </section>;
}
