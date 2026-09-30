import { useEffect, useRef, useState } from "react";
import { Check, Eye, EyeOff, FolderOpen, MonitorPlay, Plus, Save, Trash2 } from "lucide-react";
import { api } from "../api";
import type { AppSettings, LlmProviderId, LlmStatus } from "../types";
import { pickFolder } from "../lib/filePicker";

interface SettingsPageProps {
  settings: AppSettings;
  onChange: (settings: AppSettings) => void;
}

interface ProviderOption {
  value: LlmProviderId;
  label: string;
  /** CLI providers borrow the credentials of a CLI that is already signed in. */
  cli?: "claude-cli" | "opencode-cli";
  note?: string;
}

const providerOptions: ProviderOption[] = [
  { value: "none", label: "사용 안 함" },
  { value: "claude-cli", label: "Claude CLI", cli: "claude-cli", note: "claude 명령이 로그인되어 있으면 API 키 없이 사용합니다." },
  { value: "opencode-cli", label: "OpenCode CLI", cli: "opencode-cli", note: "opencode 명령이 로그인되어 있으면 API 키 없이 사용합니다." },
  { value: "ollama", label: "Ollama (로컬)" },
  { value: "openai", label: "OpenAI" },
  { value: "anthropic", label: "Anthropic" },
  { value: "google", label: "Google Gemini" },
  { value: "openai-compatible", label: "OpenAI 호환 API" },
];

const cliProviderIds = new Set(["claude-cli", "opencode-cli"]);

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
    const serverChanged = JSON.stringify(lastServerSettings.current) !== JSON.stringify(settings);
    lastServerSettings.current = settings;
    if (serverChanged) setDraft(settings);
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
  function toggleAccount(id: string) {
    field("youtubeAccounts", draft.youtubeAccounts.map((account) => (account.id === id ? { ...account, selected: !account.selected } : account)));
  }
  async function connectYoutube() {
    try {
      const result = await api.connectYoutube();
      setMessage("브라우저 창에서 YouTube 계정을 선택해 주세요. 연결이 끝나면 이 화면을 새로고침하세요.");
      window.open(result.authorizationUrl, "_blank", "noopener,noreferrer");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "YouTube 계정을 추가할 수 없습니다.");
    }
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
    <section className="panel settings-panel"><div className="settings-panel-heading"><div><h2>LLM</h2><p>가사와 네 가지 음악 스타일을 생성할 모델을 설정합니다.</p></div></div><div className="form-grid"><label className="form-field"><span>제공자</span><select value={draft.llmProvider} onChange={(e) => field("llmProvider", e.target.value as LlmProviderId)}>{providerOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select>{isCli && <small className={cliStatus?.available ? "field-ok" : "field-warn"}>{cliStatus ? (cliStatus.available ? `${provider?.cli === "claude-cli" ? "claude" : "opencode"} 명령을 찾았습니다.` : `${provider?.cli === "claude-cli" ? "claude" : "opencode"} 명령을 찾을 수 없습니다. CLI를 설치해 주세요.`) : "CLI 사용 가능 여부를 확인하는 중입니다..."}</small>}{provider?.note && !isCli && <small>{provider.note}</small>}</label><label className="form-field"><span>모델 {isCli && <em>선택</em>}</span><input value={draft.llmModel} onChange={(e) => field("llmModel", e.target.value)} placeholder={isCli ? "비워 두면 CLI 기본 모델 사용" : "gpt-5-mini"} /><small>{isCli ? "비워 두면 CLI에 설정된 기본 모델을 그대로 사용합니다." : "생성할 모델 이름을 입력하세요."}</small></label>{needsApiKey && <label className="form-field full"><span>API 키</span><div className="secret-input"><input type={showKey ? "text" : "password"} value={draft.llmApiKey} onChange={(e) => field("llmApiKey", e.target.value)} placeholder={draft.llmApiKeyStored ? "저장된 키가 있습니다. 입력하면 새 키로 교체됩니다." : "환경 변수에 저장된 키는 표시되지 않습니다"} autoComplete="off" /><button type="button" onClick={() => setShowKey(!showKey)} aria-label={showKey ? "API 키 숨기기" : "API 키 보기"}>{showKey ? <EyeOff /> : <Eye />}</button></div><small>{draft.llmApiKeyStored ? "이미 저장된 API 키를 사용하고 있습니다. 비워 두면 기존 키가 유지됩니다." : "키를 입력하면 프로젝트의 secrets 파일에 저장됩니다."}</small></label>}{needsEndpoint && <label className="form-field full"><span>기본 URL</span><input type="url" value={draft.llmBaseUrl} onChange={(e) => field("llmBaseUrl", e.target.value)} placeholder="http://127.0.0.1:11434" /><small>Ollama 서버 주소 또는 OpenAI 호환 API의 전체 주소를 입력하세요.</small></label>}</div></section>
    <section className="panel settings-panel"><div className="settings-panel-heading"><div><h2><MonitorPlay size={18} /> YouTube 업로드</h2><p>여러 채널을 추가하고, 생성된 곡을 선택한 순서대로 업로드합니다.</p></div><button type="button" className="soft-button" onClick={connectYoutube}><Plus /> 계정 추가</button></div>{draft.youtubeAccounts.length === 0 && <p className="empty-hint">연결된 채널이 없습니다. 계정 추가를 누르면 브라우저 창에서 Google 계정을 선택할 수 있습니다.</p>}<div className="account-list">{draft.youtubeAccounts.map((account) => <div className={`account-row ${account.selected ? "selected" : ""}`} key={account.id}><button type="button" className="account-check" onClick={() => toggleAccount(account.id)} aria-label={account.selected ? "업로드에서 제외" : "업로드에 포함"}>{account.selected && <Check />}</button><div><strong>{account.channelName || account.name}</strong><small>{account.connected ? account.channelId || "연결됨" : "OAuth 인증 필요"}</small></div><button type="button" className="icon-button" onClick={() => removeAccount(account.id)} aria-label="계정 삭제"><Trash2 /></button></div>)}</div><label className="form-field"><span>공개 상태</span><select value={draft.youtubePrivacyStatus} onChange={(e) => field("youtubePrivacyStatus", e.target.value as AppSettings["youtubePrivacyStatus"])}>{privacyOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label></section>
    <div className="settings-actions">{message && <p className="form-message">{message}</p>}<button className="primary-button" type="submit"><Save /> 설정 저장</button></div>
  </form></section>;
}
