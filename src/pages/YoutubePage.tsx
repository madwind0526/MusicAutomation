import { useEffect, useState } from "react";
import { LoaderCircle, RefreshCw } from "lucide-react";
import { api } from "../api";
import type { YoutubeAccount, YoutubeChannelStats } from "../types";

interface YoutubePageProps {
  target: string;
  accounts: YoutubeAccount[];
  onOpenSettings: () => void;
}

const RANGES = [7, 28, 90];
const num = (value: number) => Math.round(value).toLocaleString("ko-KR");

function AreaChart({ title, points, color, sharedMax }: { title: string; points: { date: string; value: number }[]; color: string; sharedMax?: number }) {
  if (points.length < 2) return <div className="panel yt-chart"><h3>{title}</h3><small className="nav-empty">데이터가 없습니다</small></div>;
  // With a shared max every channel is drawn on the same scale, so the heights can be compared.
  const max = Math.max(sharedMax ?? 0, ...points.map((point) => point.value), 1);
  const x = (index: number) => (index / (points.length - 1)) * 300;
  const y = (value: number) => 110 - (value / max) * 100;
  const line = points.map((point, index) => `${index ? "L" : "M"}${x(index).toFixed(1)} ${y(point.value).toFixed(1)}`).join(" ");
  return (
    <div className="panel yt-chart">
      <h3>{title} <span style={{ color: "var(--faint)" }}>· 최대 {num(max)}</span></h3>
      <svg viewBox="0 0 300 120" preserveAspectRatio="none" role="img" aria-label={title}>
        <path d={`${line} L300 110 L0 110 Z`} fill={color} opacity="0.18" />
        <path d={line} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="axis"><span>{points[0].date}</span><span>{points[points.length - 1].date}</span></div>
    </div>
  );
}

type Scale = { views: number; minutes: number; subscribers: number };

function Compare({ channels, days }: { channels: YoutubeChannelStats[]; days: number }) {
  const rows = channels.map((channel) => {
    const daily = channel.daily ?? [];
    return {
      id: channel.accountId,
      name: channel.name,
      subscribers: channel.totals?.subscribers ?? 0,
      views: daily.reduce((t, p) => t + p.views, 0),
      hours: daily.reduce((t, p) => t + p.minutes, 0) / 60,
      gained: daily.reduce((t, p) => t + p.subscribers, 0),
      totalHours: (channel.totals?.minutes ?? 0) / 60,
    };
  });
  const metrics = [
    { key: "subscribers", label: "구독자", color: "var(--green)" },
    { key: "gained", label: `구독자 증감 (${days}일)`, color: "var(--amber)" },
    { key: "views", label: `조회수 (${days}일)`, color: "var(--accent)" },
    { key: "hours", label: `시청 시간(시간, ${days}일)`, color: "var(--sky)" },
    { key: "totalHours", label: "누적 시청 시간(시간, 전체 기간)", color: "var(--red)" },
  ] as const;
  return (
    <div className="yt-charts yt-compare">
      {metrics.map((metric) => {
        const max = Math.max(...rows.map((row) => Math.abs(row[metric.key])), 1);
        return (
          <div className="panel yt-chart" key={metric.key}>
            <h3>{metric.label}</h3>
            {[...rows].sort((a, b) => b[metric.key] - a[metric.key]).map((row) => (
              <div className="yt-bar" key={row.id}>
                <span>{row.name} ({num(row[metric.key])})</span>
                <i><b style={{ width: `${(Math.abs(row[metric.key]) / max) * 100}%`, background: metric.color }} /></i>
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}

function ChannelView({ channel, days, onOpenSettings, scale }: { channel: YoutubeChannelStats; days: number; onOpenSettings: () => void; scale?: Scale }) {
  if (channel.error) return <div className="yt-warn">{channel.name}: {channel.error}</div>;
  const daily = channel.daily ?? [];
  const sum = (pick: (point: (typeof daily)[number]) => number) => daily.reduce((total, point) => total + pick(point), 0);
  const gained = sum((p) => p.subscribers);
  const top = channel.topVideos ?? [];
  return (
    <>
      {channel.analyticsError === "scope" && <div className="yt-warn">일별 통계(조회수·시청 시간)는 분석 권한이 필요합니다. 설정에서 채널을 다시 연결해 주세요. <button onClick={onOpenSettings}>설정 열기</button></div>}
      {channel.analyticsError === "api-disabled" && <div className="yt-warn">Google Cloud 콘솔에서 “YouTube Analytics API”를 사용 설정해야 일별 통계를 볼 수 있습니다.</div>}
      <div className="yt-tiles">
        <div className="yt-tile"><span>구독자</span><strong>{channel.totals?.subscribers == null ? "비공개" : num(channel.totals.subscribers)}</strong><small>{gained >= 0 ? "+" : ""}{num(gained)} (최근 {days}일)</small></div>
        <div className="yt-tile"><span>조회수</span><strong>{num(sum((p) => p.views))}</strong><small>누적 {num(channel.totals?.views ?? 0)}</small></div>
        <div className="yt-tile"><span>시청 시간</span><strong>{num(sum((p) => p.minutes) / 60)}시간</strong><small>최근 {days}일</small></div>
        <div className="yt-tile"><span>동영상</span><strong>{num(channel.totals?.videos ?? 0)}</strong><small>업로드 총계</small></div>
      </div>
      <div className="yt-charts">
        <AreaChart title="일별 조회수" color="var(--accent)" points={daily.map((p) => ({ date: p.date, value: p.views }))} sharedMax={scale?.views} />
        <AreaChart title="일별 시청 시간(분)" color="var(--sky)" points={daily.map((p) => ({ date: p.date, value: p.minutes }))} sharedMax={scale?.minutes} />
        <AreaChart title="일별 구독자 증감" color="var(--green)" points={daily.map((p) => ({ date: p.date, value: Math.max(p.subscribers, 0) }))} sharedMax={scale?.subscribers} />
      </div>
      {top.length > 0 && (
        <div className="panel">
          <table className="yt-table">
            <thead><tr><th>인기 영상 (최근 {days}일)</th><th>조회수</th><th>시청 시간(분)</th></tr></thead>
            <tbody>{top.map((video) => (
              <tr key={video.id}><td><a href={`https://www.youtube.com/watch?v=${video.id}`} target="_blank" rel="noreferrer">{video.title}</a></td><td>{num(video.views)}</td><td>{num(video.minutes)}</td></tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </>
  );
}

export function YoutubePage({ target, accounts, onOpenSettings }: YoutubePageProps) {
  const [days, setDays] = useState(28);
  const [channels, setChannels] = useState<YoutubeChannelStats[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    api.getYoutubeStats(target, days)
      .then((result) => active && setChannels(result.channels))
      .catch((cause) => active && setError(cause instanceof Error ? cause.message : "통계를 불러오지 못했습니다."))
      .finally(() => active && setLoading(false));
    return () => { active = false; };
  }, [target, days, reload]);

  const all = target === "all";
  const peak = (pick: (point: NonNullable<YoutubeChannelStats["daily"]>[number]) => number) =>
    Math.max(0, ...channels.flatMap((channel) => (channel.daily ?? []).map(pick)));
  const scale: Scale = { views: peak((p) => p.views), minutes: peak((p) => p.minutes), subscribers: peak((p) => p.subscribers) };
  const heading = all ? "전체 채널" : accounts.find((account) => account.id === target)?.channelName ?? "채널";

  return (
    <section className="standard-page page-scroll yt-page">
      <div className="yt-head">
        <div className="page-heading">
          <span className="eyebrow">YOUTUBE STATUS</span>
          <h1>{heading}</h1>
        </div>
        <div className="yt-range">
          {RANGES.map((range) => <button key={range} className={days === range ? "active" : ""} onClick={() => setDays(range)}>최근 {range}일</button>)}
          <button onClick={() => setReload((value) => value + 1)} aria-label="새로고침"><RefreshCw size={13} /></button>
        </div>
      </div>

      {loading && <div className="yt-warn" style={{ color: "var(--muted)" }}><LoaderCircle size={14} className="spin" /> 불러오는 중…</div>}
      {error && <div className="yt-warn">{error}</div>}
      {!loading && !error && channels.length === 0 && (
        <div className="yt-warn">연결된 YouTube 채널이 없습니다. <button onClick={onOpenSettings}>설정에서 연결</button></div>
      )}

      {all && channels.some((channel) => !channel.error) && <Compare channels={channels.filter((channel) => !channel.error)} days={days} />}
      {all ? (
        <div className="yt-cards" style={{ gridTemplateColumns: `repeat(${channels.length}, minmax(170px, 1fr))` }}>
          {channels.map((channel) => (
            <div className="panel yt-card" key={channel.accountId}>
              <h2>{channel.name}</h2>
              <ChannelView channel={channel} days={days} onOpenSettings={onOpenSettings} scale={scale} />
            </div>
          ))}
        </div>
      ) : channels.map((channel) => <ChannelView key={channel.accountId} channel={channel} days={days} onOpenSettings={onOpenSettings} />)}
    </section>
  );
}
