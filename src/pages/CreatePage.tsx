import { useState } from "react";
import { Check, ChevronDown, FileAudio, FolderOpen, LoaderCircle, RefreshCw, Shuffle, Sparkles, WandSparkles } from "lucide-react";
import { api } from "../api";
import type { AppSettings, GenerationJob, OutputFormat, SongLanguage, SongLength, SongMode, SongPicks, SongTranslation, StyleOption } from "../types";
import { LANGUAGE_LABELS, SONG_LANGUAGES } from "../types";
import { Toggle } from "../components/Toggle";
import { pickFolder } from "../lib/filePicker";

const exampleStyles: StyleOption[] = [
  { id: "style-1", genre: "DREAM POP", title: "별빛 드림 팝", description: "공기감 있는 여성 보컬과 넓은 신스 패드, 잔잔하게 밀려오는 후렴", tags: ["92 BPM", "여성 보컬", "몽환적"], prompt: "Style: Korean dream pop, airy female vocal over wide synth pads, Vocals are floating, breathy and weightless, Tempo slow at 92 BPM, Mood: shimmering, weightless, like starlight spreading over still water" },
];

const sampleLyrics = `[Verse 1]\n낯선 새벽 끝에 번지는 불빛\n조용히 마음을 깨우는 노래\n\n[Pre-Chorus]\n멀리 돌아온 시간 너머로\n우리의 계절이 다시 피어나\n\n[Chorus]\n별빛을 따라 너에게 갈게\n흐려진 꿈도 선명해지게\n오늘의 마음을 멜로디에 담아\n다시 시작해, 너와 나`;

const sampleInstrumental = `보컬 없이 기타와 신스가 중심이 됩니다.\n\n[Intro] 아르페지오 기타 아웃트로\n[Verse] 클린 기타와 딥 신스 패드\n[Chorus] 일렉트릭 기타 리드, 드럼 인\n[Outro] 페이드 아웃`;

const shorten = (text: string, length = 26) => (text.length > length ? `${text.slice(0, length)}…` : text);

/** What the lists gave a song, in one line, so the user can see what the random draw chose. */
function picksText(picks: SongPicks) {
  return [
    picks.style && `스타일 ${shorten(picks.style)}`,
    picks.vocal && `보컬 ${shorten(picks.vocal)}`,
    picks.mood && `분위기 ${shorten(picks.mood)}`,
    picks.genre && `장르 ${shorten(picks.genre)}`,
    picks.seasonLabel && `계절 ${picks.seasonLabel}`,
    picks.album && `화풍 ${shorten(picks.album, 32)}`,
  ].filter(Boolean).join(" · ");
}

/** A batch can skip a whole song or just one of its tracks, so the message names whichever applies. */
function skippedText(items: { song?: number; language?: SongLanguage; error: string }[]) {
  return items
    .map((item) => `${item.song ? `${item.song}번째 곡 ` : ""}${item.language ? `${LANGUAGE_LABELS[item.language]}: ` : ""}${item.error}`)
    .join(" / ");
}

// The server runs these in one request, so the label advances on a timer while it waits.
const AUTO_STEP_ORDER = [
  "주제를 고르는 중",
  "가사를 만드는 중",
  "스타일을 만드는 중",
  "한국어 곡을 생성하는 중",
  "번역하고 추가 곡을 생성하는 중",
  "업로드를 기다리는 중",
];

interface CreatePageProps {
  settings: AppSettings;
  onJobsCreated: (jobs: GenerationJob[]) => void;
  onOpenSettings: () => void;
}

/** Everything the generation request is built from, so a caller can submit a prepared result
 *  before React has flushed the state updates that would fill the form. */
interface SongForm {
  direction: string;
  title: string;
  lyrics: string;
  styles: StyleOption[];
  selectedStyleIndex: number;
  baseStyle: string;
  translations: SongTranslation[];
  mode: SongMode;
  /** The topic was picked by the app rather than typed. */
  directionPicked?: boolean;
  /** What the instruction lists gave this song (style, vocal, mood, genre, season, album look). */
  picks?: SongPicks | null;
}

export function CreatePage({ settings, onJobsCreated, onOpenSettings }: CreatePageProps) {
  const [direction, setDirection] = useState("");
  const [title, setTitle] = useState("");
  const [mode, setMode] = useState<SongMode>("melody");
  const [lyrics, setLyrics] = useState("");
  const [styles, setStyles] = useState<StyleOption[]>([]);
  const [selectedStyleIndex, setSelectedStyleIndex] = useState(0);
  const [useLora, setUseLora] = useState(false);
  const [loraName, setLoraName] = useState("");
  const [loraStrength, setLoraStrength] = useState(0.7);
  const [refine, setRefine] = useState(true);
  const [postProcess, setPostProcess] = useState(true);
  const [preset, setPreset] = useState("mastering-1");
  const [format, setFormat] = useState<OutputFormat>("mp4");
  const [outputRoot, setOutputRoot] = useState(settings.outputRoot);
  const [count, setCount] = useState(1);
  const [songLength, setSongLength] = useState<SongLength>("normal");
  const [shortPercent, setShortPercent] = useState(30);
  const [uploadAfter, setUploadAfter] = useState(true);
  // Every track starts checked: one click makes the Korean, English, Japanese, Chinese and instrumental versions.
  const [languages, setLanguages] = useState<SongLanguage[]>([...SONG_LANGUAGES]);
  // Checked: lyrics, style and translations are prepared by the start button (a topic is picked when the box is empty).
  const [random, setRandom] = useState(true);
  // Which of the Settings list the instrumental track uses; falls back to the first (the default) if it was removed.
  const [instLoraName, setInstLoraName] = useState(() => readLastInstrumentalLora().name);
  const instLoraChoice = settings.instrumentalLoras.includes(instLoraName) ? instLoraName : settings.instrumentalLoras[0] ?? "";
  // Kept as typed so "0." can be entered; it is only read as a number when the songs are queued.
  const [instLoraStrength, setInstLoraStrength] = useState(() => readLastInstrumentalLora().strength);
  const instLoraStrengthValue = Number(instLoraStrength);
  const instLoraStrengthValid = instLoraStrength.trim() !== "" && Number.isFinite(instLoraStrengthValue) && instLoraStrengthValue >= 0 && instLoraStrengthValue <= 2;
  const usesInstrumental = mode === "instrumental" || languages.includes("inst");
  const [baseStyle, setBaseStyle] = useState("");
  const [translations, setTranslations] = useState<SongTranslation[]>([]);
  const [working, setWorking] = useState<"lyrics" | "styles" | "submit" | "auto" | null>(null);
  const [autoStep, setAutoStep] = useState("");
  const [message, setMessage] = useState("");

  const channelFor = (language: SongLanguage) => settings.youtubeAccounts.find((account) => account.role === language && account.connected);
  const canMakeStyles = mode === "instrumental" ? Boolean(direction.trim()) : Boolean(lyrics.trim());
  const extraLanguages = languages.filter((item) => item !== "ko");
  const trackCount = mode === "melody" ? languages.length : 1;
  const uploadTracks = languages.filter((language) => mode === "melody" || language === "ko");
  // YouTube takes video only; audio files are still made and saved, just never uploaded.
  const skipsUpload = format !== "mp4" && uploadTracks.some((language) => channelFor(language));

  function toggleLanguage(language: SongLanguage) {
    setLanguages((current) => {
      // At least one track stays checked, otherwise there would be nothing to make. Order follows the track list.
      if (current.includes(language)) return current.length > 1 ? current.filter((item) => item !== language) : current;
      return SONG_LANGUAGES.filter((item) => item === language || current.includes(item));
    });
  }

  async function makeLyrics() {
    if (!direction.trim()) return setMessage("먼저 만들고 싶은 노래의 방향을 입력해 주세요.");
    setWorking("lyrics");
    setMessage("");
    try {
      const result = await api.generateLyrics(direction, mode);
      setLyrics(result.lyrics);
      setTitle(result.title);
      if (result.styles?.length) {
        setStyles(result.styles);
        setSelectedStyleIndex(0);
      }
    } catch {
      setLyrics(mode === "instrumental" ? sampleInstrumental : sampleLyrics);
      setMessage("서버에 연결할 수 없어 미리보기 가사를 만들었습니다.");
    } finally {
      setWorking(null);
    }
  }

  async function makeStyles() {
    if (!canMakeStyles) return setMessage("가사를 만들거나 곡의 방향을 입력해 주세요.");
    setWorking("styles");
    setMessage("");
    try {
      const result = await api.generateStyles(direction, lyrics, mode, title);
      setStyles(result.styles);
      setSelectedStyleIndex(0);
      if (result.title) setTitle(result.title);
    } catch {
      setStyles(exampleStyles);
      setSelectedStyleIndex(0);
      setMessage("서버에 연결할 수 없어 예시 스타일 4개를 표시합니다.");
    } finally {
      setWorking(null);
    }
  }

  /**
   * Picks a topic when the direction box is empty, fills in the lyrics, the style and the
   * translations, then generates and uploads straight away - the form is filled too, so the
   * prepared result stays reviewable on screen while the songs are rendering.
   */
  async function makeRandom() {
    setWorking("auto");
    setMessage("");
    setAutoStep("주제를 고르는 중");
    const stepTimer = window.setInterval(() => {
      setAutoStep((current) => {
        const index = AUTO_STEP_ORDER.indexOf(current);
        return AUTO_STEP_ORDER[Math.min(Math.max(index, 0) + 1, AUTO_STEP_ORDER.length - 1)];
      });
    }, 9000);
    try {
      const result = await api.prepareSong({ direction, mode, languages, length: songLength, shortPercent });
      // The snapshot is what gets submitted: React has not flushed the setters below yet, so
      // reading the state variables here would still yield the previous, empty values.
      const form: SongForm = {
        direction: result.direction,
        title: result.title,
        lyrics: result.lyrics,
        styles: result.styles,
        selectedStyleIndex: result.selectedStyleIndex,
        baseStyle: result.baseStyle,
        translations: result.translations,
        mode: result.mode,
        directionPicked: result.directionPicked,
        picks: result.picks,
      };
      setDirection(form.direction);
      setTitle(form.title);
      setLyrics(form.lyrics);
      setStyles(form.styles);
      setBaseStyle(form.baseStyle);
      setTranslations(form.translations);
      setSelectedStyleIndex(form.selectedStyleIndex);
      if (form.mode !== mode) setMode(form.mode);
      const failed = skippedText(result.skipped);
      setMessage([
        result.directionPicked ? "주제를 골랐습니다." : "방향대로 준비했습니다.",
        result.picks ? `선택: ${picksText(result.picks)}` : "",
        result.short ? "이번 곡은 짧게(약 2분 30초) 만들었습니다." : "",
        failed ? `실패: ${failed}` : "",
      ].filter(Boolean).join(" "));
      // Preparing only took the first request; generation and upload run from here without a
      // second click, which is the whole point of the random button.
      window.clearInterval(stepTimer);
      await runSubmit(form);
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "가사와 스타일을 준비하지 못했습니다.");
    } finally {
      window.clearInterval(stepTimer);
      setWorking(null);
      setAutoStep("");
    }
  }

  function currentForm(): SongForm {
    return { direction, title, lyrics, styles, selectedStyleIndex, baseStyle, translations, mode };
  }

  /** Renders the Korean song plus every checked track; each track uploads to its own channel. */
  async function runSubmit(form: SongForm) {
    const { direction: dir, title: ttl, lyrics: lyr, mode: songMode, styles: formStyles, baseStyle: formBase, translations: formTranslations } = form;
    if (!dir.trim()) return setMessage("노래의 방향을 입력해 주세요.");
    if (!formStyles.length) return setMessage("먼저 스타일을 만들어 주세요.");
    if (useLora && !loraName.trim()) return setMessage("LoRA를 적용하려면 LoRA 이름을 입력해 주세요.");
    if (usesInstrumental && !instLoraStrengthValid) return setMessage("연주곡 LoRA 강도는 0 이상 2 이하의 숫자로 입력해 주세요.");

    // A song that is already instrumental has no lyrics to translate and no vocal-free copy to add.
    const wanted = languages.filter((item) => songMode === "melody" || item === "ko");
    setWorking("submit");
    setMessage("");
    setAutoStep(wanted.length > 1 ? "번역하고 곡을 생성하는 중" : "노래를 만드는 중");
    try {
      const result = await api.queueSong({
        title: ttl.trim() || dir.trim().slice(0, 40),
        direction: dir,
        lyrics: lyr,
        baseStyle: formBase || formStyles[0].prompt,
        mode: songMode,
        languages: wanted,
        translations: formTranslations,
        useLora,
        loraName,
        loraStrength,
        instrumentalLora: instLoraChoice ? { name: instLoraChoice, strength: instLoraStrengthValue } : undefined,
        refine,
        postProcess,
        postProcessPreset: preset,
        outputFormat: format,
        outputRoot,
        count,
        length: songLength,
        shortPercent,
        randomDirection: form.directionPicked === true,
        picks: form.picks ?? undefined,
        upload: uploadAfter,
      });
      // Remembered only once the songs are really queued, so it is the value that was last used.
      if (usesInstrumental && instLoraChoice) rememberInstrumentalLora(instLoraChoice, instLoraStrength);
      onJobsCreated(result.songs.map((song) => previewJob({ title: song.title, outputFormat: format, mode: song.language === "inst" ? "instrumental" : songMode, count: 1, language: song.language }, song.jobId)));
      const failed = skippedText(result.skipped);
      setMessage(`${result.songs.length}개 트랙을 생성 큐에 넣었습니다.${failed ? ` 실패: ${failed}` : ""}`);
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "노래를 만들지 못했습니다.");
    } finally {
      setWorking(null);
      setAutoStep("");
    }
  }

  /** The manual path: generate whatever the form currently holds. */
  async function submit() {
    await runSubmit(currentForm());
  }

  // One start button for both paths: random prepares everything first, manual uses what is on screen.
  async function start() {
    if (random) await makeRandom();
    else await submit();
  }

  async function chooseOutputRoot() {
    const picked = await pickFolder("저장 폴더 선택");
    if (picked) setOutputRoot(picked);
  }

  return (
    <div className="create-layout">
      <section className="create-main page-scroll">
        <div className="page-heading create-heading">
          <span className="eyebrow">CREATE MUSIC</span>
          <h1>어떤 음악을 만들까요?</h1>
          <p>
            아이디어를 입력하면 가사와 스타일을 준비하고, 선택한 설정으로 음악을 자동 생성합니다.<br className="heading-break" />
            랜덤하게 만들기를 체크하면 "생성 시작" 한 번으로 주제·가사·스타일 준비부터 업로드까지 진행합니다.
          </p>
        </div>

        <section className="panel direction-panel">
          <div className="step-title">
            <span>1</span>
            <div><h2>노래의 방향</h2><p>장면, 감정, 이야기, 원하는 보컬을 자유롭게 적어 주세요.</p></div>
            <label className={`random-toggle${random ? " active" : ""}`} title="체크하면 시작할 때 가사·스타일·번역을 자동으로 준비합니다. 방향이 비어 있으면 주제도 랜덤으로 고릅니다.">
              <input type="checkbox" checked={random} disabled={working !== null} onChange={(event) => setRandom(event.target.checked)} />
              <Shuffle /> 랜덤하게 만들기
            </label>
          </div>
          <textarea value={direction} onChange={(event) => setDirection(event.target.value)} rows={5} placeholder="예: 늦은 밤 드라이브를 하며 지난 사랑을 떠올리는 몽환적인 노래. 여성 보컬, 서정적이지만 후렴은 힘차게..." />
          <div className="direction-tools">
            <div className="segment-control" aria-label="곡 모드">
              <button className={mode === "melody" ? "active" : ""} onClick={() => setMode("melody")}>보컬 곡</button>
              <button className={mode === "instrumental" ? "active" : ""} onClick={() => setMode("instrumental")}>연주곡</button>
            </div>
            <button className="soft-button" onClick={makeLyrics} disabled={working !== null || !direction.trim() || random} title={random ? "랜덤하게 만들기를 끄면 직접 가사를 만들 수 있습니다." : undefined}>
              {working === "lyrics" ? <LoaderCircle className="spin" /> : <WandSparkles />} {mode === "instrumental" ? "연주곡 구성 준비" : "AI 가사 만들기"}
            </button>
          </div>
          {working === "auto" && <p className="auto-progress"><LoaderCircle className="spin" /> {autoStep}</p>}
        </section>

        {(lyrics || working === "lyrics") && <section className="panel content-panel">
          <div className="panel-heading"><div><span className="eyebrow">LYRICS</span><h2>{mode === "instrumental" ? "연주곡 구성" : "AI가 만든 가사"}</h2></div><button className="icon-text-button" onClick={makeLyrics} disabled={working !== null}><RefreshCw /> 다시 만들기</button></div>
          <textarea className="lyrics-editor" value={lyrics} onChange={(event) => setLyrics(event.target.value)} rows={12} />
          <div className="panel-footer"><span>내용을 직접 수정할 수 있습니다.</span><button className="primary-button small" onClick={makeStyles} disabled={working !== null || !canMakeStyles}>{working === "styles" ? <LoaderCircle className="spin" /> : <Sparkles />} 스타일 만들기</button></div>
        </section>}

        {(styles.length > 0 || working === "styles") && <section className="styles-section">
          <div className="section-heading"><div><span className="eyebrow">STYLE</span><h2>이 노래에 어울리는 스타일</h2></div><span>SongYUE2에 그대로 전달됩니다</span></div>
          <div className="style-grid">
            {working === "styles" && styles.length === 0
              ? <p className="empty-hint">스타일을 만드는 중입니다.</p>
              : styles.map((style) => <div key={style.id} className="style-card selected">
                <div className="style-card-top"><span>{style.genre}</span><i><Check /></i></div>
                <h3>{style.title}</h3><p>{style.description}</p><div className="tags">{style.tags.map((tag) => <em key={tag}>{tag}</em>)}</div>
                <details className="style-prompt"><summary>원문 스타일 프롬프트</summary><code>{style.prompt}</code></details>
              </div>)}
          </div>
        </section>}

        {translations.length > 0 && <section className="panel content-panel">
          <div className="panel-heading">
            <div><span className="eyebrow">TRANSLATION</span><h2>번역 가사</h2></div>
            <span className="same-style-note">같은 스타일로 각각 곡을 만듭니다</span>
          </div>
          {translations.map((entry) => <div key={entry.language} className="translation-block">
            <h3><b>{LANGUAGE_LABELS[entry.language]}</b><span>{entry.title}</span></h3>
            <pre className="song-text">{entry.lyrics}</pre>
          </div>)}
        </section>}
      </section>

      <aside className="parameter-rail">
        <div className="parameter-scroll">
          <div className="rail-heading"><span className="eyebrow">PARAMETERS</span><h2>생성 설정</h2><p>모든 곡에 공통으로 적용됩니다.</p></div>
          <div className="setting-block"><label>곡 제목 <em>선택</em></label><input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="비워 두면 방향 요약으로 자동 생성" /></div>
          <div className="setting-block"><label>생성 모드</label><div className="select-wrap"><select value={mode} onChange={(e) => setMode(e.target.value as SongMode)}><option value="melody">Melody · 보컬 곡</option><option value="instrumental">Instrumental · 연주곡</option></select><ChevronDown /></div></div>
          {mode === "instrumental" && <div className="setting-block"><label>연주곡 LoRA</label><InstrumentalLoraSelect loras={settings.instrumentalLoras} value={instLoraChoice} onChange={setInstLoraName} strength={instLoraStrength} onStrengthChange={setInstLoraStrength} strengthValid={instLoraStrengthValid} onOpenSettings={onOpenSettings} /></div>}
          <div className="setting-block inline"><div><label>LoRA 적용</label><small>추가 학습 모델을 사용합니다.</small></div><Toggle checked={useLora} onChange={setUseLora} label="LoRA 적용" /></div>
          {useLora && <div className="nested-settings"><div className="setting-block"><label>LoRA 이름</label><input value={loraName} onChange={(e) => setLoraName(e.target.value)} placeholder="사용할 LoRA 이름" /></div><div className="setting-block"><div className="range-label"><label>강도</label><b>{loraStrength.toFixed(1)}</b></div><input type="range" min="0" max="2" step="0.1" value={loraStrength} onChange={(e) => setLoraStrength(Number(e.target.value))} /><div className="range-scale"><span>0</span><span>2</span></div></div></div>}
          <div className="setting-block inline"><div><label>AI 곡 다듬기</label><small>생성 결과를 자동으로 보정합니다.</small></div><Toggle checked={refine} onChange={setRefine} label="AI 곡 다듬기" /></div>
          <div className="setting-block inline"><div><label>후처리</label><small>마스터링 프리셋을 적용합니다.</small></div><Toggle checked={postProcess} onChange={setPostProcess} label="후처리" /></div>
          {postProcess && <div className="setting-block"><label>후처리 프리셋</label><div className="select-wrap"><select value={preset} onChange={(e) => setPreset(e.target.value)}><option value="mastering-1">mastering-1</option><option value="mastering-2">mastering-2</option><option value="broadcast">broadcast</option></select><ChevronDown /></div></div>}
          <div className="setting-block"><label>출력 형식</label>{skipsUpload && <small className="field-warn">MP3/WAV는 YouTube에 올릴 수 없어 자동 업로드가 건너뛰어집니다. 업로드하려면 MP4를 선택하세요.</small>}<div className="format-picker">{(["wav", "mp3", "mp4"] as OutputFormat[]).map((item) => <button key={item} className={format === item ? "active" : ""} onClick={() => setFormat(item)}>{item.toUpperCase()}{item === "mp4" && <small>영상</small>}</button>)}</div></div>
          <div className="setting-block"><label>저장 폴더</label><div className="path-input"><input value={outputRoot} onChange={(e) => setOutputRoot(e.target.value)} placeholder="기본: 프로젝트의 output 폴더" /><button type="button" aria-label="저장 폴더 선택" onClick={chooseOutputRoot}><FolderOpen /></button></div><small>저장 위치: {`{폴더}\\YYMMDD-일련 번호.${format}`} (가사·스타일 txt 포함)</small></div>
          <div className="setting-block"><label>만들 곡 수</label><div className="number-stepper"><button onClick={() => setCount(Math.max(1, count - 1))}>−</button><input type="number" min="1" max="100" value={count} onChange={(e) => setCount(Math.min(100, Math.max(1, Number(e.target.value))))} /><button onClick={() => setCount(Math.min(100, count + 1))}>＋</button></div><small>2곡 이상이면 첫 곡을 제외한 나머지는 방향에서 새로 써서, 곡마다 다른 가사·다른 스타일이 됩니다.</small></div>
          <div className="setting-block"><label>노래 길이</label><select value={songLength} onChange={(e) => setSongLength(e.target.value as SongLength)}><option value="normal">보통 (약 3분 30초~4분)</option><option value="short">짧게 (약 2분 30초)</option><option value="mixed">섞기 (일부만 짧게)</option></select>{songLength === "mixed" && <div className="number-stepper"><button onClick={() => setShortPercent(Math.max(0, shortPercent - 10))}>−</button><input type="number" min="0" max="100" value={shortPercent} onChange={(e) => setShortPercent(Math.min(100, Math.max(0, Number(e.target.value) || 0)))} /><button onClick={() => setShortPercent(Math.min(100, shortPercent + 10))}>＋</button></div>}<small>{songLength === "mixed" ? `곡마다 ${shortPercent}%의 확률로 짧은 곡이 됩니다. ` : ""}노래의 구간 수로 길이를 정하며 연주곡 길이는 바뀌지 않습니다. 랜덤으로 만들 때는 첫 곡부터 적용되고, 직접 쓴 가사는 그대로 씁니다.</small></div>
          <div className="upload-summary"><div><span>YouTube 업로드 채널</span>{!uploadAfter && <b>업로드 안 함</b>}</div>{languages.filter((language) => mode === "melody" || language === "ko").map((language) => { const channel = channelFor(language); return <p key={language}>{LANGUAGE_LABELS[language]} → {channel ? channel.channelName : "채널 연결 안 됨 (업로드 안 함)"}</p>; })}<label className="upload-hold"><input type="checkbox" checked={uploadAfter} onChange={(event) => setUploadAfter(event.target.checked)} /> 만든 뒤 YouTube에 자동 업로드</label><button onClick={onOpenSettings}>계정 설정</button></div>
          <div className="setting-block">
            <label>배치 생성 <em>{languages.length}개 · 총 {trackCount * count}곡</em></label>
            <p className="setting-help">체크한 것마다 곡 수만큼 만들고, 각각 전용 YouTube 채널에 올립니다.</p>
            <div className="language-picker">
              {SONG_LANGUAGES.filter((language) => language !== "inst").map((language) => {
                const active = languages.includes(language);
                // The last checked track cannot be unchecked, so a batch always makes something.
                const locked = active && languages.length === 1;
                return <label key={language} className={`language-option${active ? " active" : ""}${locked ? " locked" : ""}`}>
                  <input
                    type="checkbox"
                    checked={active}
                    disabled={locked}
                    onChange={() => toggleLanguage(language)}
                  />
                  <span>{LANGUAGE_LABELS[language]}</span>
                </label>;
              })}
            </div>
            <div className="language-picker instrumental-picker">
              <label className={`language-option${languages.includes("inst") ? " active" : ""}`}>
                <input type="checkbox" checked={languages.includes("inst")} disabled={languages.length === 1 && languages.includes("inst")} onChange={() => toggleLanguage("inst")} />
                <span>{LANGUAGE_LABELS.inst}</span>
                <em>멜로디 없는 연주곡</em>
              </label>
            </div>
            {languages.includes("inst") && <InstrumentalLoraSelect loras={settings.instrumentalLoras} value={instLoraChoice} onChange={setInstLoraName} strength={instLoraStrength} onStrengthChange={setInstLoraStrength} strengthValid={instLoraStrengthValid} onOpenSettings={onOpenSettings} />}
            {mode === "melody" && !languages.includes("ko") && <small>한국어 곡은 만들지 않습니다. 한국어 가사는 번역의 원본으로만 쓰입니다.</small>}
            {extraLanguages.length > 0 && (mode === "instrumental"
              ? <small>연주곡은 가사가 없어 추가 트랙이 적용되지 않습니다.</small>
              : <small>{extraLanguages.map((item) => LANGUAGE_LABELS[item]).join(" · ")} 버전이 {count}곡씩 추가 생성됩니다.</small>)}
          </div>
        </div>
        <div className="rail-footer">
          {message && <p className="form-message">{message}</p>}
          <button className="primary-button generate-button" onClick={start} disabled={working !== null || (!random && !styles.length)}>{working === "submit" ? <LoaderCircle className="spin" /> : <FileAudio />} {trackCount * count}곡 생성 시작</button>
          <p>{uploadAfter ? "언어마다 연결된 전용 채널에 각각 업로드합니다." : "업로드하지 않고 만들기만 합니다."}</p>
        </div>
      </aside>
    </div>
  );
}

// The instrumental LoRA and strength used last time. Browser storage can be missing or blocked, so every
// access is guarded and the form simply starts from the defaults without it.
const LAST_INSTRUMENTAL_LORA_KEY = "music-automation:last-instrumental-lora";

function readLastInstrumentalLora(): { name: string; strength: string } {
  try {
    const saved = JSON.parse(window.localStorage.getItem(LAST_INSTRUMENTAL_LORA_KEY) ?? "null");
    const strength = Number(saved?.strength);
    return {
      name: typeof saved?.name === "string" ? saved.name : "",
      strength: Number.isFinite(strength) && strength >= 0 && strength <= 2 ? String(strength) : "1",
    };
  } catch {
    return { name: "", strength: "1" };
  }
}

function rememberInstrumentalLora(name: string, strength: string) {
  try {
    window.localStorage.setItem(LAST_INSTRUMENTAL_LORA_KEY, JSON.stringify({ name, strength: Number(strength) }));
  } catch {
    // Not being able to remember is harmless.
  }
}

/** Picks the LoRA of the instrumental track from the names kept in Settings, and the strength to apply it with. */
function InstrumentalLoraSelect({ loras, value, onChange, strength, onStrengthChange, strengthValid, onOpenSettings }: { loras: string[]; value: string; onChange: (name: string) => void; strength: string; onStrengthChange: (value: string) => void; strengthValid: boolean; onOpenSettings: () => void }) {
  if (!loras.length) return <small className="field-warn">설정에 연주곡 LoRA가 없습니다. <button type="button" className="link-button" onClick={onOpenSettings}>설정에서 추가</button></small>;
  return <div className="instrumental-lora">
    <div className="instrumental-lora-pick">
      <label><span>연주곡 LoRA</span>
        <span className="select-wrap"><select value={value} onChange={(event) => onChange(event.target.value)}>{loras.map((name) => <option key={name} value={name}>{name}</option>)}</select><ChevronDown /></span>
      </label>
      <label><span>강도</span>
        <input type="number" min="0" max="2" step="0.1" value={strength} onChange={(event) => onStrengthChange(event.target.value)} aria-label="연주곡 LoRA 강도" aria-invalid={!strengthValid} title="0 ~ 2" />
      </label>
    </div>
    {!strengthValid && <small className="field-warn">강도는 0 이상 2 이하의 숫자여야 합니다.</small>}
    <small>악기만 곡에는 이 LoRA만 적용됩니다. 목록은 <button type="button" className="link-button" onClick={onOpenSettings}>설정</button>에서 바꿉니다.</small>
  </div>;
}

/** The queue view shows these until the real job list catches up; jobId keeps them linkable. */
function previewJob(payload: { title: string; outputFormat: OutputFormat; mode: SongMode; count: number; language: SongLanguage }, jobId = ""): GenerationJob {
  return {
    id: jobId || `preview-${Date.now()}-${payload.title}`,
    title: payload.title,
    status: "queued",
    progress: 0,
    count: payload.count,
    completed: 0,
    format: payload.outputFormat,
    mode: payload.mode,
    language: payload.language,
    createdAt: new Date().toISOString(),
    songs: [],
    uploads: 0,
    accountName: "",
    error: "",
  };
}
