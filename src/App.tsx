import { useCallback, useEffect, useRef, useState } from "react";
import { Sidebar } from "./components/Sidebar";
import { Topbar } from "./components/Topbar";
import { FolderPickerHost } from "./components/FolderPickerHost";
import { PlayerBar, type PlayerRequest } from "./components/PlayerBar";
import { CreatePage } from "./pages/CreatePage";
import { LibraryPage } from "./pages/LibraryPage";
import { QueuePage } from "./pages/QueuePage";
import { YoutubePage } from "./pages/YoutubePage";
import { SettingsPage } from "./pages/SettingsPage";
import { api } from "./api";
import type { AppSettings, GenerationJob, HealthStatus, LibrarySong, PageId, SongLanguage, SystemStats } from "./types";
import { DEFAULT_INSTRUCTION_SETTINGS } from "./types";

const defaultSettings: AppSettings = {
  songyueApiUrl: "http://127.0.0.1:4311",
  llmProvider: "none",
  llmModel: "",
  llmApiKey: "",
  llmApiKeyStored: false,
  llmBaseUrl: "",
  youtubeAccounts: [],
  youtubePrivacyStatus: "private",
  afterUpload: "keep",
  moveFolder: "",
  coverModel: "krea2",
  retentionDays: 3,
  retentionConfirmed: false,
  youtubeAiDisclosure: true,
  youtubeNotifySubscribers: false,
  outputRoot: "",
  instrumentalLoras: [],
  instruction: DEFAULT_INSTRUCTION_SETTINGS,
  schedule: { enabled: false, time: "20:00", count: 5 },
};

const titles: Record<PageId, string> = { create: "새 음악 만들기", queue: "작업 현황", library: "음악 보관함", youtube: "YouTube 현황", settings: "설정" };

// SongYUE2 answers one request per song and a batch of N songs runs for minutes, so the queue is
// polled instead of pushed. 4s is short enough that the progress bar visibly moves, and the
// settings poll on the same interval is what makes a freshly linked YouTube channel show up
// without a manual reload.
const POLL_INTERVAL_MS = 4000;
const HEALTH_POLL_INTERVAL_MS = 15000;

export default function App() {
  const [page, setPage] = useState<PageId>("create");
  const [jobs, setJobs] = useState<GenerationJob[]>([]);
  const [settings, setSettings] = useState<AppSettings>(defaultSettings);
  const [health, setHealth] = useState<HealthStatus>({ songyue: false, llm: false });
  const [stats, setStats] = useState<SystemStats | null>(null);
  const [youtubeTarget, setYoutubeTarget] = useState("all");
  const [notice, setNotice] = useState("");
  const [focusStem, setFocusStem] = useState("");
  // The footer player belongs to the app, not to the library page, so a song keeps playing while the page changes.
  const [player, setPlayer] = useState<PlayerRequest | null>(null);
  const [playing, setPlaying] = useState(false);
  // Bumped when a song file is rebuilt (new album picture) so the footer reads the new file.
  const [songFileVersion, setSongFileVersion] = useState(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const playingSongId = player ? player.queue[player.index]?.id ?? "" : "";

  useEffect(() => {
    let active = true;
    const poll = async () => {
      const [jobResult, settingsResult] = await Promise.allSettled([api.getJobs(), api.getSettings()]);
      if (!active) return;
      if (jobResult.status === "fulfilled") setJobs(jobResult.value.jobs);
      if (settingsResult.status === "fulfilled") setSettings(settingsResult.value);
    };
    void poll();
    const timer = window.setInterval(poll, POLL_INTERVAL_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  // Health is polled on a slower cadence than the queue because it makes an outbound request to
  // SongYUE2 itself, and that server is busy generating a song.
  useEffect(() => {
    let active = true;
    const check = async () => {
      const result = await api.health().catch(() => null);
      if (active && result) setHealth(result);
    };
    void check();
    const timer = window.setInterval(check, HEALTH_POLL_INTERVAL_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  // The load of the PC is read from SongYUE2 every 2 seconds, but only while this tab is visible: it makes
  // an nvidia-smi call on the other side, and a hidden tab has nobody to show it to.
  useEffect(() => {
    let active = true;
    const read = async () => {
      if (document.visibilityState !== "visible") return;
      const result = await api.getSystemStats().catch(() => null);
      if (!active) return;
      setStats(result && !("unavailable" in result) ? result : null);
    };
    void read();
    const timer = window.setInterval(read, 2000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  function addJobs(newJobs: GenerationJob[]) {
    setJobs((current) => [...newJobs, ...current.filter((job) => !newJobs.some((added) => added.id === job.id))]);
    setPage("queue");
  }

  async function refreshJobs() {
    try {
      setJobs((await api.getJobs()).jobs);
    } catch {
      // The next scheduled poll will pick this back up.
    }
  }

  // Every queue button shares this: run the call, show the server's Korean reason if it refuses, and
  // re-read the list so the card reflects what actually happened.
  async function runJobAction(action: () => Promise<unknown>) {
    setNotice("");
    try {
      await action();
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "요청을 처리하지 못했습니다.");
    } finally {
      void refreshJobs();
    }
  }

  const cancelJob = (id: string) => runJobAction(() => api.cancelJob(id));
  const retryJob = (id: string) => runJobAction(() => api.retryJob(id));
  const uploadJob = (id: string) => runJobAction(() => api.uploadJob(id));
  const deleteJob = (id: string) => runJobAction(() => api.deleteJob(id));
  const openJobFolder = (id: string) => runJobAction(() => api.openJobFolder(id));
  // Clears the finished jobs from the list (the songs stay) and starts every failed job again.
  const clearFinishedJobs = () => runJobAction(() => api.clearFinishedJobs());
  const retryFailedJobs = () => runJobAction(async () => {
    const result = await api.retryFailedJobs();
    setNotice(result.retried ? `실패한 작업 ${result.retried}개를 다시 시작했습니다.` : "다시 시작할 실패한 작업이 없습니다.");
  });

  /** Plays a song in the footer; asking for the song that is already loaded pauses or resumes it instead. */
  function playInFooter(song: LibrarySong, queue: LibrarySong[]) {
    if (player && playingSongId === song.id) {
      const audio = audioRef.current;
      if (audio) {
        if (audio.paused) void audio.play().catch(() => undefined);
        else audio.pause();
        return;
      }
    }
    const index = Math.max(0, queue.findIndex((item) => item.id === song.id));
    setPlayer((current) => ({ queue: queue.length ? queue : [song], index, token: (current?.token ?? 0) + 1 }));
  }

  const changeFooterSong = useCallback((index: number) => {
    setPlayer((current) => (current && index >= 0 && index < current.queue.length ? { ...current, index, token: current.token + 1 } : current));
  }, []);

  function playSong(stem: string) {
    setFocusStem(stem);
    setPage("library");
  }

  const connectedRoles = settings.youtubeAccounts
    .filter((account) => account.connected && account.role)
    .map((account) => account.role as SongLanguage);

  return <div className="app-shell"><Sidebar page={page} onPageChange={setPage} jobs={jobs} songyueOnline={health.songyue} accounts={settings.youtubeAccounts} youtubeTarget={youtubeTarget} onYoutubeTarget={setYoutubeTarget} /><main><Topbar title={titles[page]} health={health} stats={stats} />{page === "create" && <CreatePage settings={settings} onJobsCreated={addJobs} onOpenSettings={() => setPage("settings")} />}{page === "queue" && <QueuePage jobs={jobs} connectedRoles={connectedRoles} notice={notice} onCancel={cancelJob} onRetry={retryJob} onUpload={uploadJob} onDelete={deleteJob} onOpenFolder={openJobFolder} onPlay={playSong} onRefresh={refreshJobs} onClearFinished={clearFinishedJobs} onRetryFailed={retryFailedJobs} />}{page === "library" && <LibraryPage focusStem={focusStem} onFocusHandled={() => setFocusStem("")} onJobsCreated={addJobs} jobs={jobs} settings={settings} playingSongId={playingSongId} playing={playing} onPlaySong={playInFooter} onSongFileChanged={() => setSongFileVersion((value) => value + 1)} />}{page === "youtube" && <YoutubePage target={youtubeTarget} accounts={settings.youtubeAccounts} onOpenSettings={() => setPage("settings")} />}{page === "settings" && <SettingsPage settings={settings} onChange={setSettings} />}{player && <PlayerBar request={player} audioRef={audioRef} version={songFileVersion} onIndexChange={changeFooterSong} onPlayingChange={setPlaying} onClose={() => { setPlayer(null); setPlaying(false); }} />}</main><FolderPickerHost /></div>;
}
