import { SongYueError } from "../songyue/errors.mjs";

const CHANNELS_URL = "https://www.googleapis.com/youtube/v3/channels";
const VIDEOS_URL = "https://www.googleapis.com/youtube/v3/videos";
const REPORTS_URL = "https://youtubeanalytics.googleapis.com/v2/reports";
const CACHE_MS = 5 * 60 * 1000;
const cache = new Map();

const isoDay = (date) => date.toISOString().slice(0, 10);

async function getJson(fetchImpl, url, accessToken) {
  const response = await fetchImpl(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  const payload = await response.json().catch(() => ({}));
  return { response, payload };
}

// Analytics needs its own scope; an account linked before it was requested gets 403 and has to be linked again.
function analyticsFailure(response, payload) {
  const message = payload?.error?.message ?? "";
  if (response.status === 403 && /insufficient|scope/i.test(message)) return "scope";
  if (response.status === 403 && /not been used|disabled|enable/i.test(message)) return "api-disabled";
  return `error:${response.status} ${message.slice(0, 160)}`;
}

async function analyticsReport(fetchImpl, accessToken, params) {
  const query = new URLSearchParams({ ids: "channel==MINE", ...params });
  const { response, payload } = await getJson(fetchImpl, `${REPORTS_URL}?${query}`, accessToken);
  if (!response.ok) return { failure: analyticsFailure(response, payload) };
  const names = (payload.columnHeaders ?? []).map((column) => column.name);
  return { rows: (payload.rows ?? []).map((row) => Object.fromEntries(names.map((name, index) => [name, row[index]]))) };
}

/**
 * One channel's dashboard numbers: lifetime totals from the Data API (always available with the existing
 * scopes) and the per-day series from the Analytics API (needs yt-analytics.readonly, so it can be missing).
 */
export async function fetchChannelStats({ account, uploader, days = 28, fetchImpl = globalThis.fetch }) {
  const key = `${account.id}:${days}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

  const accessToken = await uploader.refreshAccessToken(account);
  const { response, payload } = await getJson(fetchImpl, `${CHANNELS_URL}?part=snippet,statistics&mine=true`, accessToken);
  if (!response.ok) {
    throw new SongYueError(`채널 통계 조회에 실패했습니다 (${response.status}): ${(payload?.error?.message ?? "").slice(0, 200)}`, {
      code: "YOUTUBE_STATS_FAILED",
      status: 502,
    });
  }
  const channel = (payload.items ?? [])[0];
  const stats = channel?.statistics ?? {};
  const totals = {
    subscribers: stats.hiddenSubscriberCount ? null : Number(stats.subscriberCount ?? 0),
    views: Number(stats.viewCount ?? 0),
    videos: Number(stats.videoCount ?? 0),
  };

  // Analytics data lags about two days behind, so the window ends the day before yesterday.
  const end = new Date(Date.now() - 2 * 86400000);
  const start = new Date(end.getTime() - (days - 1) * 86400000);
  const range = { startDate: isoDay(start), endDate: isoDay(end) };
  // Lifetime watch time: the same report over the whole life of the channel, whatever range the page shows.
  const since = (channel?.snippet?.publishedAt ?? "2005-04-23").slice(0, 10);
  const [lifetime, daily, top] = await Promise.all([
    analyticsReport(fetchImpl, accessToken, { startDate: since, endDate: isoDay(end), metrics: "estimatedMinutesWatched" }),
    analyticsReport(fetchImpl, accessToken, {
      ...range,
      metrics: "views,estimatedMinutesWatched,subscribersGained,subscribersLost",
      dimensions: "day",
      sort: "day",
    }),
    analyticsReport(fetchImpl, accessToken, { ...range, metrics: "views,estimatedMinutesWatched", dimensions: "video", sort: "-views", maxResults: "5" }),
  ]);

  let topVideos = [];
  if (top.rows?.length) {
    const ids = top.rows.map((row) => row.video).join(",");
    const titles = await getJson(fetchImpl, `${VIDEOS_URL}?part=snippet&id=${ids}`, accessToken);
    const byId = new Map((titles.payload.items ?? []).map((item) => [item.id, item.snippet?.title ?? item.id]));
    topVideos = top.rows.map((row) => ({ id: row.video, title: byId.get(row.video) ?? row.video, views: row.views, minutes: row.estimatedMinutesWatched }));
  }

  const value = {
    accountId: account.id,
    channelTitle: channel?.snippet?.title ?? account.channelName ?? account.id,
    totals: { ...totals, minutes: lifetime.rows?.[0]?.estimatedMinutesWatched ?? null },
    days,
    daily: (daily.rows ?? []).map((row) => ({
      date: row.day,
      views: row.views,
      minutes: row.estimatedMinutesWatched,
      subscribers: row.subscribersGained - row.subscribersLost,
    })),
    topVideos,
    analyticsError: daily.failure ?? "",
  };
  cache.set(key, { at: Date.now(), value });
  return value;
}
