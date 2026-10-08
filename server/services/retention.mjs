export const DEFAULT_RETENTION_DAYS = 3;

/** Days to keep songs and jobs: a whole number of days, or -1 for "never delete". Anything else falls back to the default. */
export function normalizeRetentionDays(value) {
  if (value === "" || value === null || value === undefined) return DEFAULT_RETENTION_DAYS;
  const number = Number(value);
  return Number.isInteger(number) && number >= -1 && number <= 3650 ? number : DEFAULT_RETENTION_DAYS;
}

/** A date as the YYMMDD stamp the song numbers start with, in local time. */
export function dateStampOf(date) {
  const year = String(date.getFullYear() % 100).padStart(2, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}${month}${day}`;
}

/**
 * The oldest day that is still kept: today minus the number of days. With 3 days on Oct 8 the days Oct 5, 6, 7 and 8
 * stay and everything made on Oct 4 or before goes. A song is judged by the date in its number, the job by the day it
 * was created.
 */
export function cutoffStamp(now, days) {
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days);
  return dateStampOf(day);
}

/** What the retention setting would delete right now. Nothing at all when the setting is -1. */
export function findExpired({ songs = [], jobs = [], days, now = new Date() }) {
  if (!Number.isInteger(days) || days < 0) return { songs: [], jobs: [] };
  const cutoff = cutoffStamp(now, days);
  return {
    cutoff,
    songs: songs.filter((song) => /^\d{6}$/.test(String(song.dateStamp ?? "")) && song.dateStamp < cutoff),
    jobs: jobs.filter((job) => {
      const created = new Date(job.createdAt);
      return !Number.isNaN(created.getTime()) && dateStampOf(created) < cutoff;
    }),
  };
}

/**
 * Deletes what has expired: the songs (audio, lyric and style files, wherever they are - the output folder or the
 * archive folder), the jobs of the queue page and the library's hidden marks for those songs. One song or job that
 * cannot be removed does not stop the rest.
 */
export async function applyRetention({ days, now = new Date(), songs, jobs, deleteSong, removeJob, forget }) {
  const expired = findExpired({ songs, jobs, days, now });
  const result = { songs: 0, jobs: 0, failed: 0, cutoff: expired.cutoff ?? "" };
  const gone = [];
  for (const song of expired.songs) {
    try {
      if (await deleteSong(song)) {
        result.songs += 1;
        gone.push(song.stem);
      }
    } catch {
      result.failed += 1;
    }
  }
  for (const job of expired.jobs) {
    try {
      if (removeJob(job.id)) result.jobs += 1;
    } catch {
      result.failed += 1;
    }
  }
  if (gone.length && forget) await forget(gone).catch(() => undefined);
  return result;
}
