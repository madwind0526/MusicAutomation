import { Activity, Cpu, Wifi } from "lucide-react";
import type { HealthStatus, SystemStats } from "../types";

const PROVIDER_LABELS: Record<string, string> = {
  "claude-cli": "Claude CLI",
  "codex-cli": "Codex CLI",
  "opencode-cli": "OpenCode CLI",
  ollama: "Ollama",
  openai: "OpenAI",
  anthropic: "Anthropic",
  gemini: "Gemini",
};

// Green below 70 %, amber above it, red above 90 % - the same thresholds as the monitor of SongYUE2.
const level = (percent: number) => (percent > 90 ? "high" : percent > 70 ? "mid" : "");

function Meter({ label, percent, title }: { label: string; percent: number; title: string }) {
  const value = Math.min(100, Math.max(0, Math.round(percent)));
  return <span className="meter" title={title}>
    <b><em>{label}</em>{value}%</b>
    <span className={`meter-fill ${level(value)}`} style={{ width: `${value}%` }} />
  </span>;
}

const gb = (megabytes: number) => (megabytes / 1024).toFixed(1);

/** Says what the GPU is busy with, so a full GPU is not a mystery. */
function activityLabel(stats: SystemStats): { text: string; busy: boolean } {
  const activity = stats.activity;
  if (!activity) return { text: "", busy: false };
  if (activity.music && activity.image) return { text: "음악·이미지 생성 중", busy: true };
  if (activity.music) return { text: activity.detail || "음악 생성 중", busy: true };
  if (activity.image) return { text: "이미지 생성 중", busy: true };
  return { text: "대기 중", busy: false };
}

export function Topbar({ title, health, stats }: { title: string; health: HealthStatus; stats: SystemStats | null }) {
  const provider = health.llmProvider ? PROVIDER_LABELS[health.llmProvider] ?? health.llmProvider : "";
  const gpu = stats?.gpu ?? null;
  const activity = stats ? activityLabel(stats) : null;
  return (
    <header className="topbar">
      <div className="mobile-brand"><span className="brand-mark">♪</span><b>Music Automation</b></div>
      <div className="top-title"><span>WORKSPACE</span><strong>{title}</strong></div>
      <div className="server-summary">
        <span><i className={health.songyue ? "online" : "offline"} /><Wifi size={14} /> SongYUE2</span>
        <span title={provider ? `가사·스타일·번역에 쓰는 LLM: ${provider}` : "사용할 수 있는 LLM이 없습니다"}>
          <i className={health.llm ? "online" : "offline"} /><Activity size={14} /> LLM{provider && <em className="llm-provider">{provider}</em>}
        </span>
        <span className="gpu" title={gpu ? `GPU: ${gpu.name}` : "SongYUE2에 연결되면 자원 사용량이 표시됩니다"}><Cpu size={14} /> {gpu ? gpu.name : "로컬 생성 서버"}</span>
        {stats && <span className="resource-usage" aria-label="자원 사용량">
          {gpu && gpu.utilization !== null && <Meter label="GPU" percent={gpu.utilization} title={`GPU 사용률 ${gpu.utilization}%`} />}
          {gpu && gpu.vramUsedMb !== null && gpu.vramTotalMb > 0 && <Meter label="VRAM" percent={(gpu.vramUsedMb / gpu.vramTotalMb) * 100} title={`GPU 메모리(VRAM) ${gb(gpu.vramUsedMb)} / ${Math.round(gpu.vramTotalMb / 1024)} GB`} />}
          {stats.cpuPercent !== null && <Meter label="CPU" percent={stats.cpuPercent} title={`CPU 사용률 ${stats.cpuPercent}%`} />}
          {stats.ramTotalMb > 0 && <Meter label="RAM" percent={(stats.ramUsedMb / stats.ramTotalMb) * 100} title={`메인 메모리(RAM) ${gb(stats.ramUsedMb)} / ${Math.round(stats.ramTotalMb / 1024)} GB`} />}
        </span>}
        {activity?.text && <span className={`activity${activity.busy ? " busy" : ""}`} title="지금 GPU를 쓰고 있는 작업">{activity.text}</span>}
      </div>
    </header>
  );
}
