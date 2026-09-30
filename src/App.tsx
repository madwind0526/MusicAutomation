import { useEffect, useState } from "react";
import { Sidebar } from "./components/Sidebar";
import { Topbar } from "./components/Topbar";
import { FolderPickerHost } from "./components/FolderPickerHost";
import { CreatePage } from "./pages/CreatePage";
import { LibraryPage } from "./pages/LibraryPage";
import { QueuePage } from "./pages/QueuePage";
import { SettingsPage } from "./pages/SettingsPage";
import { api } from "./api";
import type { AppSettings, GenerationJob, PageId } from "./types";

const defaultSettings: AppSettings = {
  songyueApiUrl: "http://127.0.0.1:4311",
  llmProvider: "none",
  llmModel: "",
  llmApiKey: "",
  llmApiKeyStored: false,
  llmBaseUrl: "",
  youtubeAccounts: [],
  youtubePrivacyStatus: "private",
  outputRoot: "",
};

const titles: Record<PageId, string> = { create: "새 음악 만들기", queue: "작업 현황", library: "음악 보관함", settings: "설정" };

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
  const [health, setHealth] = useState({ songyue: false, llm: false });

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

  async function cancelJob(id: string) {
    try {
      await api.cancelJob(id);
    } finally {
      void refreshJobs();
    }
  }

  async function retryJob(id: string) {
    try {
      await api.retryJob(id);
    } finally {
      void refreshJobs();
    }
  }

  return <div className="app-shell"><Sidebar page={page} onPageChange={setPage} jobs={jobs} songyueOnline={health.songyue} /><main><Topbar title={titles[page]} health={health} />{page === "create" && <CreatePage settings={settings} onJobsCreated={addJobs} onOpenSettings={() => setPage("settings")} />}{page === "queue" && <QueuePage jobs={jobs} onCancel={cancelJob} onRetry={retryJob} />}{page === "library" && <LibraryPage />}{page === "settings" && <SettingsPage settings={settings} onChange={setSettings} />}</main><FolderPickerHost /></div>;
}
