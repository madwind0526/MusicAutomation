import { useEffect, useRef, useState } from "react";
import { Eye, EyeOff, FolderOpen, MonitorPlay, Plus, Save, Trash2 } from "lucide-react";
import { api } from "../api";
import type { AfterUploadAction, AppSettings, LlmProviderId, LlmStatus, RetentionPreview, SongLanguage, YoutubePlaylist } from "../types";
import { LANGUAGE_LABELS, SONG_LANGUAGES } from "../types";
import { pickFolder } from "../lib/filePicker";
import { InstructionPanel } from "../components/InstructionPanel";

interface SettingsPageProps {
  settings: AppSettings;
  onChange: (settings: AppSettings) => void;
}

interface ProviderOption {
  value: LlmProviderId;
  label: string;
  /** CLI providers borrow the credentials of a CLI that is already signed in. */
  cli?: "claude-cli" | "codex-cli" | "opencode-cli";
  note?: string;
}

const providerOptions: ProviderOption[] = [
  { value: "none", label: "사용 안 함" },
  { value: "claude-cli", label: "Claude CLI", cli: "claude-cli", note: "claude 명령이 로그인되어 있으면 API 키 없이 사용합니다." },
  { value: "codex-cli", label: "Codex CLI", cli: "codex-cli", note: "codex 명령이 ChatGPT에 로그인되어 있으면 API 키 없이 사용합니다." },
  { value: "opencode-cli", label: "OpenCode CLI", cli: "opencode-cli", note: "opencode 명령이 로그인되어 있으면 API 키 없이 사용합니다." },
  { value: "ollama", label: "Ollama (로컬)" },
  { value: "openai", label: "OpenAI" },
  { value: "anthropic", label: "Anthropic" },
  { value: "google", label: "Google Gemini" },
  { value: "openai-compatible", label: "OpenAI 호환 API" },
];

const cliProviderIds = new Set(["claude-cli", "codex-cli", "opencode-cli"]);

const afterUploadOptions: { value: AfterUploadAction; label: string; note: string }[] = [
  { value: "keep", label: "그냥 둔다", note: "업로드가 끝난 곡도 저장 폴더에 그대로 둡니다." },
  { value: "move", label: "이동한다", note: "업로드에 성공한 곡의 mp4와 가사·스타일 txt를 아래 폴더로 함께 옮깁니다." },
  { value: "delete", label: "지운다", note: "업로드에 성공한 곡의 mp4 파일을 삭제합니다. 복구할 수 없고 가사·스타일 txt는 남습니다." },
];

const privacyOptions = [
  { value: "private", label: "비공개" },
  { value: "unlisted", label: "일부 공개" },
  { value: "public", label: "공개" },
];

export function SettingsPage({ settings, onChange }: SettingsPageProps) {
  const [draft, setDraft] = useState(settings);
  const [showKey, setShowKey] = useState(false);
  const [message, setMessage] = useState("");
  const [llmStatus, setLlmStatus] = useState<LlmStatus | null>(null);
  // The last value received from the server. Re-seeding compares against this instead of against
  // the draft: the background poll delivers a fresh object every few seconds, and comparing it to
  // the draft would discard whatever the user was in the middle of typing.
  const lastServerSettings = useRef(settings);

  useEffect(() => {
    if (lastServerSettings.current === settings) return;
    const previous = lastServerSettings.current;
    lastServerSettings.current = settings;
    // Only the parts that changed on the server replace the form: a list that was just written changes the
    // instruction part, and that must not throw away what is being typed in the LLM or YouTube fields.
    const changed = (Object.keys(settings) as (keyof AppSettings)[]).filter((key) => JSON.stringify(previous[key]) !== JSON.stringify(settings[key]));
    if (changed.length) setDraft((current) => ({ ...current, ...Object.fromEntries(changed.map((key) => [key, settings[key]])) }));
  }, [settings]);

  useEffect(() => {
    let cancelled = false;
    api.llmStatus().then((status) => {
      if (!cancelled) setLlmStatus(status);
    }).catch(() => {
      // The settings screen stays usable without the availability badges.
    });
    return () => { cancelled = true; };
  }, [draft.llmProvider]);

  function field<K extends keyof AppSettings>(key: K, value: AppSettings[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }
  // The LoRAs SongYUE2 really has, so a typed name can be checked; null when SongYUE2 cannot be reached.
  const [installed, setInstalled] = useState<{ name: string; displayName: string }[] | null>(null);
  useEffect(() => {
    let active = true;
    api.getAdapters().then((result) => {
      if (active) setInstalled(result.unavailable ? null : result.adapters);
    }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  const installedLoras = installed ? installed.map((item) => item.name) : null;
  const installedLabels = Object.fromEntries((installed ?? []).map((item) => [item.name, item.displayName]));

  function changeLora(index: number, name: string) {
    field("instrumentalLoras", draft.instrumentalLoras.map((lora, at) => (at === index ? name : lora)));
  }
  function removeLora(index: number) {
    field("instrumentalLoras", draft.instrumentalLoras.filter((_, at) => at !== index));
  }
  function addLora() {
    field("instrumentalLoras", [...draft.instrumentalLoras, ""]);
  }
  // What the number in the retention field would delete right now; asked again a moment after it changes.
  const [retention, setRetention] = useState<RetentionPreview | null>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      api.getRetention(draft.retentionDays).then(setRetention).catch(() => setRetention(null));
    }, 400);
    return () => window.clearTimeout(timer);
  }, [draft.retentionDays]);
  const [playlistState, setPlaylistState] = useState<Record<string, { loading: boolean; error: string; items: YoutubePlaylist[] }>>({});
  async function connectYoutube(role: SongLanguage) {
    try {
      const result = await api.connectYoutube(role);
      setMessage(`브라우저 창에서 ${LANGUAGE_LABELS[role]} 곡을 올릴 YouTube 채널을 선택해 주세요. 연결이 끝나면 이 화면이 자동으로 갱신됩니다.`);
      window.open(result.authorizationUrl, "_blank", "noopener,noreferrer");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "YouTube 계정을 추가할 수 없습니다.");
    }
  }
  async function loadPlaylists(accountId: string) {
    setPlaylistState((current) => ({ ...current, [accountId]: { loading: true, error: "", items: current[accountId]?.items ?? [] } }));
    try {
      const result = await api.getYoutubePlaylists(accountId);
      setPlaylistState((current) => ({ ...current, [accountId]: { loading: false, error: "", items: result.playlists } }));
    } catch (error) {
      setPlaylistState((current) => ({ ...current, [accountId]: { loading: false, error: error instanceof Error ? error.message : "재생목록을 불러오지 못했습니다.", items: [] } }));
    }
  }
  function choosePlaylist(accountId: string, playlistId: string) {
    const title = playlistState[accountId]?.items.find((item) => item.id === playlistId)?.title ?? "";
    field("youtubeAccounts", draft.youtubeAccounts.map((account) => (account.id === accountId ? { ...account, playlistId, playlistTitle: playlistId ? title : "" } : account)));
  }
  async function removeAccount(id: string) {
    try {
      const saved = await api.removeYoutube(id);
      onChange(saved);
    } catch {
      /* The local draft is still updated so the row disappears in preview mode. */
    }
    field("youtubeAccounts", draft.youtubeAccounts.filter((account) => account.id !== id));
  }
  async function chooseOutputRoot() {
    const picked = await pickFolder("저장 폴더 선택");
    if (picked) field("outputRoot", picked);
  }
  async function chooseMoveFolder() {
    const picked = await pickFolder("이동할 폴더 선택");
    if (picked) field("moveFolder", picked);
  }
  async function save(event: React.FormEvent) {
    event.preventDefault();
    try {
      const saved = await api.saveSettings(draft);
      onChange(saved);
      setMessage("설정을 저장했습니다.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "설정을 저장하지 못했습니다.");
    }
  }

  const provider = providerOptions.find((option) => option.value === draft.llmProvider);
  const isCli = cliProviderIds.has(draft.llmProvider);
  const cliStatus = provider?.cli ? llmStatus?.clis?.[provider.cli] : undefined;
  const needsApiKey = draft.llmProvider !== "none" && draft.llmProvider !== "ollama" && !isCli;
  const needsEndpoint = draft.llmProvider === "ollama" || draft.llmProvider === "openai-compatible";

  return <section className="standard-page page-scroll settings-page"><div className="page-heading"><span className="eyebrow">SETTINGS</span><h1>설정</h1><p>LLM과 SongYUE2 서버를 연결하고 자동 업로드할 YouTube 채널을 관리합니다.</p></div><form onSubmit={save} className="settings-form">
    <section className="panel settings-panel"><div className="settings-panel-heading"><div><h2>SongYUE2 서버</h2><p>대기 중인 SongYUE2 API 서버 주소를 입력하세요.</p></div><span className="connection-pill"><i /> 확인은 작업 현황에서</span></div><label className="form-field"><span>API 주소</span><input type="url" value={draft.songyueApiUrl} onChange={(e) => field("songyueApiUrl", e.target.value)} placeholder="http://127.0.0.1:4311" /><small>서버 주소만 입력하면 나머지 경로는 자동으로 붙습니다. <code>/api/external/generate</code>를 붙여 넣어도 동일하게 동작합니다.</small></label><label className="form-field"><span>저장 폴더</span><div className="path-input"><input value={draft.outputRoot} onChange={(e) => field("outputRoot", e.target.value)} placeholder="비워 두면 프로젝트의 output 폴더" /><button type="button" aria-label="저장 폴더 선택" onClick={chooseOutputRoot}><FolderOpen /></button></div><small>각 곡은 이 폴더 아래에 <code>YYMMDD-일련번호.확장자</code> 형식으로 저장되고, 같은 이름 뒤에 <code>-lyric.txt</code>, <code>-style.txt</code>가 함께 만들어집니다.</small></label></section>
    <section className="panel settings-panel"><div className="settings-panel-heading"><div><h2>LLM</h2><p>가사와 네 가지 음악 스타일을 생성할 모델을 설정합니다.</p></div></div><div className="form-grid"><label className="form-field"><span className="field-head"><span>제공자</span>{isCli && <small className={cliStatus?.available ? "field-ok" : "field-warn"}>{cliStatus ? (cliStatus.available ? `${cliStatus.command} 명령을 찾았습니다.` : `${cliStatus.command} 명령을 찾을 수 없습니다. CLI를 설치해 주세요.`) : "CLI 사용 가능 여부를 확인하는 중입니다..."}</small>}{provider?.note && !isCli && <small>{provider.note}</small>}</span><select value={draft.llmProvider} onChange={(e) => field("llmProvider", e.target.value as LlmProviderId)}>{providerOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label><label className="form-field"><span className="field-head"><span>모델 {isCli && <em>선택</em>}</span><small>{isCli ? "비워 두면 CLI에 설정된 기본 모델을 그대로 사용합니다." : "생성할 모델 이름을 입력하세요."}</small></span><input value={draft.llmModel} onChange={(e) => field("llmModel", e.target.value)} placeholder={isCli ? "비워 두면 CLI 기본 모델 사용" : "gpt-5-mini"} /></label>{needsApiKey && <label className="form-field full"><span>API 키</span><div className="secret-input"><input type={showKey ? "text" : "password"} value={draft.llmApiKey} onChange={(e) => field("llmApiKey", e.target.value)} placeholder={draft.llmApiKeyStored ? "저장된 키가 있습니다. 입력하면 새 키로 교체됩니다." : "환경 변수에 저장된 키는 표시되지 않습니다"} autoComplete="off" /><button type="button" onClick={() => setShowKey(!showKey)} aria-label={showKey ? "API 키 숨기기" : "API 키 보기"}>{showKey ? <EyeOff /> : <Eye />}</button></div><small>{draft.llmApiKeyStored ? "이미 저장된 API 키를 사용하고 있습니다. 비워 두면 기존 키가 유지됩니다." : "키를 입력하면 프로젝트의 secrets 파일에 저장됩니다."}</small></label>}{needsEndpoint && <label className="form-field full"><span>기본 URL</span><input type="url" value={draft.llmBaseUrl} onChange={(e) => field("llmBaseUrl", e.target.value)} placeholder="http://127.0.0.1:11434" /><small>Ollama 서버 주소 또는 OpenAI 호환 API의 전체 주소를 입력하세요.</small></label>}</div></section>
    <section className="panel settings-panel"><div className="settings-panel-heading"><div><h2><MonitorPlay size={18} /> YouTube 업로드</h2><p>한국어·영어·일본어·악기만 곡을 각각 올릴 전용 채널을 하나씩 연결합니다. 연결하지 않은 항목은 곡만 만들고 업로드하지 않습니다.</p></div></div><div className="account-list">{SONG_LANGUAGES.map((role) => { const account = draft.youtubeAccounts.find((item) => item.role === role); return <div className={`account-row ${account?.connected ? "selected" : ""}`} key={role}><div><strong>{LANGUAGE_LABELS[role]} 채널</strong><small>{account ? (account.connected ? account.channelName || account.channelId || "연결됨" : "OAuth 인증 필요") : "연결된 채널 없음"}</small>{account?.connected && <div className="playlist-picker"><select aria-label={`${LANGUAGE_LABELS[role]} 채널 재생목록`} value={account.playlistId} onChange={(e) => choosePlaylist(account.id, e.target.value)}><option value="">재생목록에 추가 안 함</option>{account.playlistId && !playlistState[account.id]?.items.some((item) => item.id === account.playlistId) && <option value={account.playlistId}>{account.playlistTitle || account.playlistId}</option>}{(playlistState[account.id]?.items ?? []).map((item) => <option key={item.id} value={item.id}>{item.title} ({item.count})</option>)}</select><button type="button" className="soft-button" disabled={playlistState[account.id]?.loading} onClick={() => loadPlaylists(account.id)}>{playlistState[account.id]?.loading ? "불러오는 중" : "재생목록 불러오기"}</button></div>}{account && playlistState[account.id]?.error && <small className="field-warn">{playlistState[account.id].error}</small>}</div>{account ? <button type="button" className="icon-button" onClick={() => removeAccount(account.id)} aria-label={`${LANGUAGE_LABELS[role]} 채널 연결 해제`}><Trash2 /></button> : <button type="button" className="soft-button" onClick={() => connectYoutube(role)}><Plus /> 연결</button>}</div>; })}</div><label className="form-field"><span>공개 상태</span><select value={draft.youtubePrivacyStatus} onChange={(e) => field("youtubePrivacyStatus", e.target.value as AppSettings["youtubePrivacyStatus"])}>{privacyOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label><label className="check-field"><input type="checkbox" checked={draft.youtubeAiDisclosure} onChange={(e) => field("youtubeAiDisclosure", e.target.checked)} /><span><b>AI로 만든 음악임을 공개</b><small>업로드할 때 YouTube의 "AI 사용" 표시(Made with AI)를 켭니다. 이미 올라간 영상은 Studio에서 직접 바꿉니다.</small></span></label><label className="check-field"><input type="checkbox" checked={draft.youtubeNotifySubscribers} onChange={(e) => field("youtubeNotifySubscribers", e.target.checked)} /><span><b>업로드할 때 구독자에게 알림 보내기</b><small>꺼 두면 여러 곡을 한꺼번에 올려도 구독자에게 알림이 연달아 가지 않습니다.</small></span></label><label className="form-field"><span>업로드 후 로컬 파일</span><select value={draft.afterUpload} onChange={(e) => field("afterUpload", e.target.value as AfterUploadAction)}>{afterUploadOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select><small className={draft.afterUpload === "delete" ? "field-warn" : undefined}>{afterUploadOptions.find((option) => option.value === draft.afterUpload)?.note} 업로드에 실패한 곡과 MP3/WAV는 건드리지 않습니다.</small></label><div className="settings-row">{draft.afterUpload === "move" && <label className="form-field"><span>이동할 폴더</span><div className="path-input"><input value={draft.moveFolder} onChange={(e) => field("moveFolder", e.target.value)} placeholder="예: D:\Music-Archive" /><button type="button" aria-label="이동할 폴더 선택" onClick={chooseMoveFolder}><FolderOpen /></button></div><small>다른 드라이브도 됩니다. 폴더가 없으면 만들어 줍니다.</small></label>}<label className="form-field retention-field"><span>보관 기간 (일)</span><input type="number" min={-1} max={3650} value={draft.retentionDays} onChange={(e) => field("retentionDays", e.target.value === "" ? 3 : Math.max(-1, Math.floor(Number(e.target.value))))} /><small className={draft.retentionDays >= 0 ? "field-warn" : undefined}>{draft.retentionDays < 0 ? "-1이면 아무것도 지우지 않습니다." : `오늘부터 ${draft.retentionDays}일 전까지의 곡을 보관하고 그보다 오래된 작업 목록, 보관함의 곡, 이동한 폴더의 음악·가사·스타일을 지웁니다.`}{retention && draft.retentionDays >= 0 && ` 지금 지워질 것: 곡 ${retention.songs}개(그중 YouTube에 안 올린 곡 ${retention.notUploaded}개), 작업 ${retention.jobs}개.`}{!draft.retentionConfirmed && draft.retentionDays >= 0 && " 저장하기 전에는 지우지 않습니다."}</small></label></div></section>
    <section className="panel settings-panel"><div className="settings-panel-heading"><div><h2>자동 생성 예약</h2><p>정해진 시각에 매일 랜덤으로 곡을 만들고, 연결된 채널에 업로드합니다. 서버(앱)가 그 시각에 켜져 있어야 하며, 꺼져 있어서 놓친 날은 만들지 않습니다.</p></div></div><label className="check-field"><input type="checkbox" checked={draft.schedule.enabled} onChange={(e) => setDraft((c) => ({ ...c, schedule: { ...c.schedule, enabled: e.target.checked } }))} /><span><b>매일 자동으로 만들고 올리기</b><small>정확히 설정한 시각(분 단위)에만 실행됩니다.</small></span></label><div className="settings-row"><label className="form-field"><span>시작 시간</span><input type="time" value={draft.schedule.time} onChange={(e) => setDraft((c) => ({ ...c, schedule: { ...c.schedule, time: e.target.value || "20:00" } }))} /></label><label className="form-field"><span>곡 수</span><input type="number" min={1} max={100} value={draft.schedule.count} onChange={(e) => setDraft((c) => ({ ...c, schedule: { ...c.schedule, count: Math.max(1, Math.floor(Number(e.target.value)) || 1) } }))} /><small>연결된 채널의 언어 수만큼 트랙이 만들어집니다.</small></label></div></section>
    <section className="panel settings-panel"><div className="settings-panel-heading"><div><h2>연주곡(악기만) LoRA</h2><p>악기만 곡에 쓸 수 있는 LoRA의 종류를 등록합니다. 새 음악 만들기에서 그중 하나를 고르고 강도를 정합니다. 목록의 첫 번째가 기본 선택입니다.</p></div></div>
      <div className="lora-list">{draft.instrumentalLoras.map((lora, index) => {
        const missing = installedLoras !== null && lora.trim() !== "" && !installedLoras.includes(lora.trim());
        return <div className="lora-item" key={index}>
          <div className="lora-row">
            <input list="installed-loras" value={lora} onChange={(e) => changeLora(index, e.target.value)} placeholder="SongYUE2에 설치된 LoRA 이름" aria-label={`LoRA ${index + 1} 이름`} />
            <button type="button" className="icon-button" disabled={draft.instrumentalLoras.length <= 1} onClick={() => removeLora(index)} aria-label={`LoRA ${index + 1} 삭제`}><Trash2 /></button>
          </div>
          {missing && <small className="field-warn">SongYUE2에 설치되어 있지 않은 이름입니다. 이 LoRA를 고르면 LoRA 없이 만들어져 보컬이 섞일 수 있습니다.</small>}
        </div>;
      })}</div>
      <datalist id="installed-loras">{(installedLoras ?? []).map((name) => <option key={name} value={name}>{installedLabels[name]}</option>)}</datalist>
      <div className="lora-actions"><button type="button" className="soft-button" onClick={addLora}><Plus /> LoRA 추가</button><small>{installedLoras === null ? "SongYUE2에 연결할 수 없어 설치된 LoRA 목록을 확인하지 못했습니다." : `SongYUE2에 설치된 LoRA ${installedLoras.length}개 · 이름 칸을 누르면 목록이 나옵니다.`}</small></div>
    </section>
    <InstructionPanel value={draft.instruction} coverModel={draft.coverModel} onCoverModelChange={(model) => field("coverModel", model)} onChange={(update) => setDraft((current) => ({ ...current, instruction: update(current.instruction) }))} />
    <div className="settings-actions">{message && <p className="form-message">{message}</p>}<button className="primary-button" type="submit"><Save /> 설정 저장</button></div>
  </form></section>;
}
