import { useState } from "react";
import { ChevronDown, Clock3, Library, Music2, Settings, Sparkles, MonitorPlay } from "lucide-react";
import type { GenerationJob, PageId, YoutubeAccount } from "../types";

interface SidebarProps {
  page: PageId;
  onPageChange: (page: PageId) => void;
  jobs: GenerationJob[];
  songyueOnline: boolean;
  accounts: YoutubeAccount[];
  youtubeTarget: string;
  onYoutubeTarget: (target: string) => void;
}

export function Sidebar({ page, onPageChange, jobs, songyueOnline, accounts, youtubeTarget, onYoutubeTarget }: SidebarProps) {
  const [youtubeOpen, setYoutubeOpen] = useState(false);
  const linked = accounts.filter((account) => account.connected);
  const active = jobs.filter((job) => !["done", "failed", "cancelled"].includes(job.status));
  const average = active.length
    ? Math.round(active.reduce((sum, job) => sum + job.progress, 0) / active.length)
    : 0;
  const items = [
    { id: "create" as const, label: "새 음악 만들기", icon: Sparkles },
    { id: "queue" as const, label: "작업 현황", icon: Clock3, count: active.length },
    { id: "library" as const, label: "음악 보관함", icon: Library },
  ];

  return (
    <aside className="sidebar">
      <button type="button" className="brand" onClick={() => onPageChange("create")} aria-label="Music Automation 홈">
        <span className="brand-mark"><Music2 size={17} /></span>
        <span className="brand-copy">Music <b>Automation</b><small>SongYUE2 Studio</small></span>
      </button>

      <nav aria-label="주 메뉴">
        <span className="nav-caption">WORKSPACE</span>
        {items.map(({ id, label, icon: Icon, count }) => (
          <button key={id} className={`nav-item ${page === id ? "active" : ""}`} onClick={() => onPageChange(id)}>
            <Icon size={18} /><span>{label}</span>{count ? <em>{count}</em> : null}
          </button>
        ))}
        <button className={`nav-item ${page === "youtube" ? "active" : ""}`} aria-expanded={youtubeOpen} onClick={() => setYoutubeOpen((open) => !open)}>
          <MonitorPlay size={18} /><span>YouTube 현황</span><ChevronDown size={14} className={`nav-chevron ${youtubeOpen ? "open" : ""}`} />
        </button>
        {youtubeOpen && (
          <div className="nav-sub">
            {[{ id: "all", label: "전체 종합" }, ...linked.map((account) => ({ id: account.id, label: account.channelName || account.name }))].map((item) => (
              <button key={item.id} className={`nav-item sub ${page === "youtube" && youtubeTarget === item.id ? "active" : ""}`}
                onClick={() => { onYoutubeTarget(item.id); onPageChange("youtube"); }}>
                <span>{item.label}</span>
              </button>
            ))}
            {linked.length === 0 && <small className="nav-empty">연결된 채널이 없습니다</small>}
          </div>
        )}
      </nav>

      {active.length > 0 && (
        <section className="sidebar-progress" aria-live="polite">
          <div><span>음악 생성 중</span><strong>{active.length}작업</strong></div>
          <div className="progress-track"><i style={{ width: `${average}%` }} /></div>
          <small>{active[0]?.title}</small>
        </section>
      )}

      <nav className="sidebar-bottom" aria-label="관리 메뉴">
        <button className={`nav-item ${page === "settings" ? "active" : ""}`} onClick={() => onPageChange("settings")}>
          <Settings size={18} /><span>설정</span>
        </button>
      </nav>
      <div className="local-status">
        <strong><i className={songyueOnline ? "" : "offline"} /> SongYUE2 서버</strong>
        <p>{songyueOnline ? "연결됨 · 곡 생성 가능" : "연결되지 않음 · 서버를 먼저 실행해 주세요"}</p>
      </div>
      <p className="privacy">음원과 설정은 이 PC의 자동화 서버에서 처리됩니다.</p>
    </aside>
  );
}
