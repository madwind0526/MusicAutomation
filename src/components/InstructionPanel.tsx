import { useCallback, useEffect, useState } from "react";
import { LoaderCircle, Sparkles } from "lucide-react";
import { api } from "../api";
import type { CoverModelChoice, CoverModelStatus, InstructionItemSettings, InstructionKind, InstructionSettings, InstructionStatus, Season } from "../types";
import { INSTRUCTION_KINDS, INSTRUCTION_LABELS, SEASONS, SEASON_LABELS } from "../types";
import { parseMonthRanges, seasonForMonth } from "../lib/seasons";

const KIND_TEXT: Record<InstructionKind, { about: string; placeholder: string }> = {
  style: {
    about: "노래가 어떤 이야기를 어떻게 풀어 가는지 (가사의 소재와 이야기 방식)",
    placeholder: "만들 노래 스타일을 적으세요. 예: 가을에 어울리는 감성적인 이야기. 비워 두면 알아서 만들어 줍니다.",
  },
  vocal: {
    about: "가수와 보컬, 목소리의 성별·음역·음색",
    placeholder: "만들 보컬을 적으세요. 예: 허스키한 중저음 여성. 비워 두면 알아서 만들어 줍니다.",
  },
  mood: {
    about: "노래의 분위기(무드)",
    placeholder: "만들 분위기를 적으세요. 예: 쓸쓸하지만 따뜻한. 비워 두면 알아서 만들어 줍니다.",
  },
  genre: {
    about: "노래의 장르 (영어 문구, 스타일 프롬프트에 그대로 들어갑니다)",
    placeholder: "만들 장르를 적으세요. 예: 재즈와 블루스 계열. 비워 두면 알아서 만들어 줍니다.",
  },
  album: {
    about: "앨범 그림의 화풍 (영어 문구, 그림 프롬프트에 그대로 들어갑니다)",
    placeholder: "만들 앨범 화풍을 적으세요. 예: 손으로 그린 따뜻한 그림. 비워 두면 알아서 만들어 줍니다.",
  },
};

type Message = { text: string; error: boolean };

/**
 * The settings of what a random song is drawn from: the season, and five lists (style, vocal, mood, genre, album look).
 * Each list is a markdown file the user can edit or have the LLM write here from a request and a count.
 */
export function InstructionPanel({ value, onChange, coverModel, onCoverModelChange }: {
  value: InstructionSettings;
  /** The ComfyUI model that draws the album picture, chosen next to the album look list. */
  coverModel: CoverModelChoice;
  onCoverModelChange: (model: CoverModelChoice) => void;
  /** An update function, so a list that finishes writing later does not overwrite what was typed meanwhile. */
  onChange: (update: (current: InstructionSettings) => InstructionSettings) => void;
}) {
  const [status, setStatus] = useState<InstructionStatus | null>(null);
  const [busy, setBusy] = useState<InstructionKind | "">("");
  const [messages, setMessages] = useState<Partial<Record<InstructionKind, Message>>>({});
  const [lists, setLists] = useState<Partial<Record<InstructionKind, string[]>>>({});
  const [opened, setOpened] = useState<Partial<Record<InstructionKind, boolean>>>({});

  const [models, setModels] = useState<CoverModelStatus | null>(null);
  useEffect(() => {
    api.getCoverModels().then(setModels).catch(() => setModels(null));
  }, []);
  const chosenModel = models?.models.find((model) => model.id === coverModel);

  const loadStatus = useCallback(() => {
    api.getInstruction().then(setStatus).catch(() => setStatus(null));
  }, []);
  useEffect(loadStatus, [loadStatus]);

  const loadItems = useCallback((kind: InstructionKind) => {
    api.getInstructionItems(kind).then((result) => setLists((current) => ({ ...current, [kind]: result.items }))).catch(() => undefined);
  }, []);

  const setMessage = (kind: InstructionKind, message: Message | null) =>
    setMessages((current) => {
      const next = { ...current };
      if (message) next[kind] = message;
      else delete next[kind];
      return next;
    });

  const changeItem = (kind: InstructionKind, patch: Partial<InstructionItemSettings>) =>
    onChange((current) => ({ ...current, items: { ...current.items, [kind]: { ...current.items[kind], ...patch } } }));

  async function generate(kind: InstructionKind) {
    const item = value.items[kind];
    setBusy(kind);
    setMessage(kind, { text: kind === "album" ? "만드는 중입니다. instruction\\album-cover 폴더에 그림이 있으면 분석하는 데 처음에는 몇 분 걸립니다." : "만드는 중입니다. 개수가 많으면 1분 넘게 걸릴 수 있습니다.", error: false });
    try {
      const result = await api.generateInstruction(kind, { text: item.text, count: item.count, file: item.file, instruction: value });
      changeItem(kind, { file: result.file });
      setMessage(kind, {
        text: `${result.pictures ? `그림 ${result.pictures}장(이번에 분석한 것 ${result.analyzed ?? 0}장${result.fromPrompts ? `, 파일에 든 프롬프트를 쓴 것 ${result.fromPrompts}장` : ""})을 보고 ` : ""}${result.count}개를 instruction\\${result.file}에 저장했습니다.${result.shortBy ? ` (요청한 ${result.requested}개 중 ${result.shortBy}개는 만들지 못했습니다)` : ""}`,
        error: false,
      });
      setLists((current) => ({ ...current, [kind]: result.items }));
      loadStatus();
    } catch (cause) {
      setMessage(kind, { text: cause instanceof Error ? cause.message : "목록을 만들지 못했습니다.", error: true });
    } finally {
      setBusy("");
    }
  }

  const month = new Date().getMonth() + 1;
  const autoSeason = seasonForMonth(month, value.seasonMonths);
  const monthErrors = Object.fromEntries(SEASONS.map((season) => [season, parseMonthRanges(value.seasonMonths[season]).error])) as Record<Season, string>;
  const anyChecked = SEASONS.some((season) => value.seasons[season]);

  return <section className="panel settings-panel instruction-panel">
    <div className="settings-panel-heading">
      <div>
        <h2><Sparkles size={18} /> 노래 구성 (Instruction)</h2>
        <p>랜덤하게 만들 때 노래를 이루는 요소를 목록에서 하나씩 뽑습니다. 목록은 <code>instruction</code> 폴더의 마크다운 파일이고, 서버를 시작할 때와 파일이 바뀔 때 읽습니다. 뽑는 난수는 오늘 날짜와 시각(YYMMDDHHMM)에서 만듭니다.</p>
      </div>
    </div>

    <div className="instruction-block">
      <header><h3>계절</h3><small>체크한 계절의 노래를 만듭니다. 자동이면 오늘 날짜의 월로 계절을 정합니다.</small></header>
      <label className="check-field">
        <input type="checkbox" checked={value.seasonAuto} onChange={(e) => onChange((current) => ({ ...current, seasonAuto: e.target.checked }))} />
        <span>
          <b>자동</b>
          <small>{value.seasonAuto ? `지금은 ${month}월이라 ${autoSeason ? `${SEASON_LABELS[autoSeason]}에 어울리는 노래를 만듭니다.` : "어느 계절에도 속하지 않아 계절을 정하지 않습니다."} 아래 월을 고치면 이 기준이 바뀝니다.` : "끄면 아래에서 체크한 계절 중 하나를 무작위로 고릅니다."}</small>
        </span>
      </label>
      <div className="season-grid">
        {SEASONS.map((season) => <div key={season} className={`season-cell${value.seasonAuto && autoSeason === season ? " now" : ""}`}>
          <label className="season-check">
            <input
              type="checkbox"
              checked={value.seasons[season]}
              disabled={value.seasonAuto}
              onChange={(e) => onChange((current) => ({ ...current, seasons: { ...current.seasons, [season]: e.target.checked } }))}
            />
            <b>{SEASON_LABELS[season]}</b>
            {value.seasonAuto && autoSeason === season && <em>오늘</em>}
          </label>
          <input
            className="season-months"
            value={value.seasonMonths[season]}
            disabled={!value.seasonAuto}
            placeholder="예: 4-5"
            aria-label={`${SEASON_LABELS[season]}의 월`}
            aria-invalid={Boolean(monthErrors[season])}
            onChange={(e) => onChange((current) => ({ ...current, seasonMonths: { ...current.seasonMonths, [season]: e.target.value } }))}
          />
          {value.seasonAuto && monthErrors[season] && <small className="field-warn">{monthErrors[season]}</small>}
        </div>)}
      </div>
      <small className="instruction-note">월은 "4-5", "12-3"(12월부터 3월까지)처럼 적습니다. 쉼표로 여러 개도 됩니다(예: 3,4,5).{!value.seasonAuto && !anyChecked ? " 계절을 하나도 체크하지 않으면 계절 없이 만듭니다." : ""}</small>
    </div>

    {INSTRUCTION_KINDS.map((kind) => {
      const item = value.items[kind];
      const info = status?.kinds.find((entry) => entry.kind === kind);
      const message = messages[kind];
      const working = busy === kind;
      return <div className="instruction-block" key={kind}>
        <header>
          <h3>{INSTRUCTION_LABELS[kind]}</h3>
          <small>{KIND_TEXT[kind].about}{info ? ` · 지금 ${info.count}개 (${info.file})` : ""}</small>
        </header>
        <textarea
          rows={2}
          value={item.text}
          placeholder={KIND_TEXT[kind].placeholder}
          aria-label={`${INSTRUCTION_LABELS[kind]} 요청`}
          onChange={(e) => changeItem(kind, { text: e.target.value })}
        />
        <div className="instruction-controls">
          <label>개수<input type="number" min={1} max={100} value={item.count} onChange={(e) => changeItem(kind, { count: Math.min(100, Math.max(1, Number(e.target.value) || 1)) })} /></label>
          <label className="instruction-file">저장할 파일<input value={item.file} placeholder={`${kind}.md`} onChange={(e) => changeItem(kind, { file: e.target.value })} /></label>
          <button type="button" className="primary-button small" disabled={busy !== ""} onClick={() => void generate(kind)}>
            {working ? <LoaderCircle className="spin" /> : <Sparkles />} Generate
          </button>
        </div>
        {message && <p className={`instruction-message${message.error ? " error" : ""}`}>{message.text}</p>}
        {kind === "album" && <label className="cover-model-field">
          <span>앨범 그림을 만드는 ComfyUI 모델</span>
          <select value={coverModel} onChange={(event) => onCoverModelChange(event.target.value as CoverModelChoice)} aria-label="앨범 그림 모델">
            <option value="auto">자동 (Krea2 → FLUX.2 → Qwen → Z-Image 순서로 쓸 수 있는 것)</option>
            {(models?.models ?? [
              { id: "zimage", label: "Z-Image Turbo", available: true, reason: "" },
              { id: "krea2", label: "Krea 2 Turbo", available: true, reason: "" },
              { id: "qwen21", label: "Qwen Image 2.1", available: true, reason: "" },
            ]).map((model) => <option key={model.id} value={model.id}>{model.label}{model.available ? "" : " (지금은 쓸 수 없음)"}</option>)}
          </select>
          {chosenModel && !chosenModel.available && <small className="field-warn">{chosenModel.reason} 그동안은 쓸 수 있는 다른 모델로 그립니다.</small>}
          {models && !models.comfyRunning && <small className="field-warn">ComfyUI가 꺼져 있어 지금은 모델 상태를 알 수 없습니다.</small>}
          <small>저장하면 다음 곡의 그림부터 이 모델로 그립니다. 서버를 다시 시작하지 않아도 됩니다.</small>
        </label>}
        <details onToggle={(e) => {
          const open = (e.currentTarget as HTMLDetailsElement).open;
          setOpened((current) => ({ ...current, [kind]: open }));
          if (open) loadItems(kind);
        }}>
          <summary>목록 보기{info ? ` (${info.count})` : ""}</summary>
          {opened[kind] && <ol className="instruction-items">{(lists[kind] ?? []).map((line, index) => <li key={`${index}-${line}`}>{line}</li>)}</ol>}
        </details>
      </div>;
    })}
    <small className="instruction-note">Generate는 목록 파일을 새로 씁니다(같은 이름의 파일은 덮어씁니다). 파일은 직접 열어 고쳐도 되고, 고친 내용은 다음 곡부터 반영됩니다. 목록이 비어 있으면 그 항목은 빠지고, 스타일·보컬·분위기가 모두 비어 있으면 예전 문구 목록(<code>data/direction-pool.json</code>)을 씁니다.</small>
  </section>;
}
