import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { prepareSong, queueSong, SONG_LANGUAGES } from "./auto-song.mjs";
import { resolveInstrumentalLora } from "../songyue/request.mjs";

export const DEFAULT_SCHEDULE = Object.freeze({ enabled: false, time: "20:00", count: 5 });

export function normalizeSchedule(input) {
  const raw = input && typeof input === "object" ? input : {};
  const count = Math.floor(Number(raw.count));
  return {
    enabled: raw.enabled === true,
    time: /^([01]\d|2[0-3]):[0-5]\d$/.test(raw.time) ? raw.time : DEFAULT_SCHEDULE.time,
    count: Number.isFinite(count) ? Math.min(100, Math.max(1, count)) : DEFAULT_SCHEDULE.count,
  };
}

function localDay(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Due only during the set minute, once per local day; a run missed because the app was off is skipped, never caught up. */
export function isDue(schedule, lastRunDay, now = new Date()) {
  if (!schedule.enabled || lastRunDay === localDay(now)) return false;
  const [hour, minute] = schedule.time.split(":").map(Number);
  return now.getHours() === hour && now.getMinutes() === minute;
}

/**
 * Makes the scheduled batch the way the create page's random button does: one prepared song, then
 * `count` different songs queued with every track that has a linked channel. Uploads follow each job.
 */
export function createScheduler({ settingsService, makeClient, instruction, jobManager, syncSongYueUrl, stateFile, now = () => new Date(), log = console }) {
  let running = false;

  async function readLastDay() {
    try {
      return JSON.parse(await readFile(stateFile, "utf8")).lastRunDay ?? "";
    } catch {
      return "";
    }
  }

  async function runBatch(settings) {
    await syncSongYueUrl(settings);
    // Only tracks that have a linked channel; with none linked the songs are still made, Korean only.
    const linked = SONG_LANGUAGES.filter((role) => settings.youtube.accounts.some((a) => a.role === role && a.clientId && a.refreshToken));
    const languages = linked.length ? linked : ["ko"];
    const client = makeClient(settings);
    const onStep = (step) => log.log(`[schedule] ${step.step}: ${step.detail}`);
    const prepared = await prepareSong({ mode: "melody", languages }, { client, instruction, onStep });
    const lora = settings.instrumentalLoras[0] ? resolveInstrumentalLora({ name: settings.instrumentalLoras[0] }) : undefined;
    const result = await queueSong(
      {
        title: prepared.title,
        direction: prepared.direction,
        lyrics: prepared.lyrics,
        baseStyle: prepared.baseStyle,
        mode: prepared.mode,
        languages,
        translations: prepared.translations,
        instrumentalLora: lora,
        outputRoot: settings.outputRoot || process.env.MUSIC_OUTPUT_ROOT || undefined,
        count: settings.schedule.count,
        randomDirection: prepared.directionPicked,
        picks: prepared.picks ?? undefined,
        upload: true,
      },
      { client, instruction, jobManager, onStep },
    );
    log.log(`[schedule] queued ${result.songs.length} tracks, skipped ${result.skipped.length}`);
  }

  async function tick() {
    if (running) return;
    running = true;
    try {
      const settings = await settingsService.load();
      if (!isDue(settings.schedule, await readLastDay(), now())) return;
      // Recorded before the run: a batch that fails halfway must not start again every 30 seconds.
      await mkdir(path.dirname(stateFile), { recursive: true });
      await writeFile(stateFile, JSON.stringify({ lastRunDay: localDay(now()) }), "utf8");
      await runBatch(settings);
    } catch (error) {
      log.warn(`[schedule] ${error instanceof Error ? error.message : error}`);
    } finally {
      running = false;
    }
  }

  return { tick, start: () => setInterval(() => void tick(), 15 * 1000).unref() };
}
