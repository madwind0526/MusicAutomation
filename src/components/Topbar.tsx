import { Activity, Cpu, Wifi } from "lucide-react";

export function Topbar({ title, health }: { title: string; health: { songyue: boolean; llm: boolean } }) {
  return (
    <header className="topbar">
      <div className="mobile-brand"><span className="brand-mark">♪</span><b>Music Automation</b></div>
      <div className="top-title"><span>WORKSPACE</span><strong>{title}</strong></div>
      <div className="server-summary">
        <span><i className={health.songyue ? "online" : "offline"} /><Wifi size={14} /> SongYUE2</span>
        <span><i className={health.llm ? "online" : "offline"} /><Activity size={14} /> LLM</span>
        <span className="gpu"><Cpu size={14} /> 로컬 생성 서버</span>
      </div>
    </header>
  );
}
