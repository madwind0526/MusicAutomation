# MusicAutomation

SongYUE2로 음악을 만들고, 표지를 입혀 mp4로 합성하고, 트랙별 YouTube 채널에 올리는 로컬 자동화 앱입니다.
방향만 입력하면(또는 비워 두면) 가사·스타일 준비부터 생성, 표지 제작, 업로드, 파일 정리까지 한 번에 진행합니다.

## 포트

| 포트 | 용도 | 비고 |
|------|------|------|
| 4311 | SongYUE2 API | **다른 프로젝트**. 이 앱은 HTTP로만 호출하며 절대 죽이지 않습니다 |
| 4312 | MusicAutomation API | Vite 개발 서버가 `/api`를 여기로 프록시 |
| 5181 | MusicAutomation UI | `http://127.0.0.1:5181` |
| 8190 | ComfyUI | SongYUE2가 띄운 것을 앨범 표지 제작에 씁니다(v0.39 이상, SongYUE2가 `--use-ck-attention`으로 켭니다) |

포트는 `C:\Claude\PORTS.md`에서 중앙 관리합니다. 변경 시 그 표를 먼저 고칩니다.

## 요구 사항

- Node.js 20 이상
- 실행 중인 SongYUE2 API 서버 (`C:\Claude\SongYUE2`의 `Start-SongYUE2.cmd`)
- ffmpeg (PATH에 없으면 `.env`의 `FFMPEG_PATH` 지정)
- LLM 제공자 1개 이상 (아래 "LLM 설정")
- YouTube 업로드 시 Google Cloud OAuth 클라이언트

## 설치와 실행

```bash
npm install
copy .env.example .env    # 값을 채워 넣습니다
```

`.env`를 먼저 채운 뒤 실행하세요. 서버가 시작할 때 한 번만 읽습니다.

```bat
start.bat      :: 4312/5181 에 이미 떠 있는 프로세스를 정리하고 dev 서버를 띄웁니다
stop.bat       :: 4312/5181 과 이 앱의 Electron/Node 프로세스만 종료합니다 (4311 은 건드리지 않음)
```

실행 후 `http://127.0.0.1:5181` 을 엽니다.

> **주의:** `dev:api`가 `node --watch`로 돌기 때문에 `server/` 아래 코드를 저장하면 API가 재시작됩니다.
> 진행 중이던 작업은 "중단됨"으로 복원되고 큐에서 다시 시도할 수 있지만, 생성 중에는 서버 코드를 고치지 마세요.
> 문서·테스트·`src/` 파일은 재시작을 일으키지 않습니다.

## 명령

| 명령 | 하는 일 |
|------|---------|
| `npm run dev` | API(`node --watch`) + Vite 개발 서버를 동시에 실행 |
| `npm run build` | `tsc -b` 후 Vite 프로덕션 번들 생성 |
| `npm start` | 빌드된 `dist/` 를 서빙하며 API 서버만 실행 |
| `npm run typecheck` | 타입 검사만 |
| `npm run check` | 서버 파일 전부 `node --check` 문법 검사 |
| `npm test` | `check` + 전체 테스트 (현재 243개) |

커밋 전에는 최소 `npm run typecheck`와 `npm test`를 돌립니다.

## 화면

**상단바** — SongYUE2·LLM 상태등, 지금 답하고 있는 **LLM 제공자**, GPU 이름, **자원 모니터**(GPU / VRAM / CPU / RAM, 70% 넘으면 노랑·90% 넘으면 빨강), 지금 GPU를 쓰는 작업("음악 생성 중" / "이미지 생성 중" / "대기 중"). 자원 값은 SongYUE2의 `/api/system/stats`를 2초마다 읽습니다.

**하단 플레이어** — 앱 전체에 하나. 곡 사진·제목, 이전/재생·일시정지/다음, 시크바(현재·전체 시간), 볼륨, 닫기. 보관함에서 보이는 목록이 재생 순서이고 곡이 끝나면 다음 곡이 이어집니다. 페이지를 옮겨도 재생이 유지됩니다.

- **만들기** — 방향 입력, `랜덤하게 만들기` 체크박스, 트랙 선택(한국어/영어/일본어/중국어/악기만), 만들 곡 수, 연주곡 LoRA와 강도, 보컬 곡 LoRA, 후처리, 출력 형식, 저장 폴더, `YouTube 자동 업로드` 체크박스. 아래 `N곡 생성 시작` 버튼 하나로 시작합니다.
- **작업 현황** — 진행 중이거나 끝난 작업. 재생, 폴더 열기, 업로드, 자세히, 취소, 다시 시도
- **음악 보관함** — 완성된 곡 카드. **사진을 누르면 팝업 없이 바로 재생**, **정보 영역을 누르면 팝업**(제목·가사·스타일 수정, 앨범 사진 새로 만들기, 노래 다시 만들기, 재생). 카드 버튼은 `YouTube 올리기`(그 곡의 트랙에 맞는 채널로 올린 뒤 설정대로 이동), 앨범 새로 만들기, 삭제. 올라간 곡은 `업로드됨` 링크, 보관 폴더로 옮겨진 곡은 `보관됨` 표시. 필터(트랙·형식·보관)와 새로고침이 있습니다.
- **설정** — LLM, 저장 폴더, 연주곡 LoRA 목록, 트랙별 YouTube 채널 연결, 공개 상태, 업로드 후 처리

## 곡 만들기 흐름

1. **랜덤하게 만들기**(기본 켜짐): 방향이 비어 있으면 `data/direction-pool.json`에서 주제 조합(LLM 호출 없음). 켜져 있으면 시작 버튼이 가사·스타일·번역 준비부터 큐 등록까지 한 번에 합니다. 끄면 직접 가사·스타일을 만든 뒤 시작합니다.
2. **스타일 후보 5개 → 랜덤 1개**: LLM에게 스타일을 5개 요청하고(서로 장르가 달라야 함) 그중 하나를 무작위로 고릅니다. SongYUE2에는 가사 + 고른 스타일 1개만 보냅니다. 후보 5개는 화면에 그대로 보입니다.
3. **만들 곡 수 N = 서로 다른 N곡**: 첫 곡은 화면에 있는 내용을 그대로 쓰고, 둘째 곡부터 LLM이 가사와 스타일을 새로 씁니다(랜덤으로 고른 주제는 곡마다 새로 뽑고, 직접 입력한 방향은 모든 곡에 같이 씁니다). 각 곡은 한 번만 렌더링합니다. 곡이 많을수록 LLM 시간이 길어집니다(곡당 몇 분).
4. 트랙마다 SongYUE2로 생성 → 표지 제작 → mp4 합성 → (업로드 체크 시) 트랙별 채널로 업로드 → 로컬 파일 정리.

`업로드하지 않고 만들기만` 하려면 `YouTube 자동 업로드`를 끄세요. 만든 곡은 보관함의 `YouTube 올리기` 버튼으로 나중에 올립니다.

## 작업 현황과 자동 삭제

- **작업 현황**: 보관함처럼 검색(제목·오류), 필터(상태·트랙), 새로 고침, `목록 비우기`(끝난 작업 기록만 지움, 곡은 그대로), `실패한 작업 다시 실행`(실패한 작업을 모두 다시 시작하고 옛 실패 기록은 지움)이 있습니다. 업로드만 실패한 곡은 다시 올리다 중복될 수 있어 이 버튼의 대상이 아닙니다.
- **보관 기간**(설정 > YouTube 업로드 > 이동할 폴더 옆): 기본 3일, `-1`이면 지우지 않습니다. 오늘부터 N일 전 날짜까지(곡 번호 YYMMDD 기준)를 보관하고 그보다 오래된 **작업 현황, 음악 보관함(출력 폴더), 이동한 폴더의 음악·가사·스타일 파일**을 지웁니다. 서버를 시작할 때와 1시간마다 실행합니다. YouTube 업로드 기록(`uploads.json`)은 지우지 않습니다.
- **안전장치**: 설정을 한 번 저장하기 전에는 지우지 않습니다(필드 아래에 지금 지워질 곡·작업 수와 YouTube에 안 올린 곡 수가 보입니다). 삭제는 되돌릴 수 없고 휴지통을 거치지 않습니다.

## 보관함 목록 비우기

보관함 위의 `목록 비우기`는 지금 보이는 곡을 목록에서만 숨깁니다. 노래 파일, 업로드 기록은 그대로이고 이후에 만든 곡은 평소처럼 보입니다. 숨긴 곡이 있으면 `숨긴 곡 N개 다시 보기`로 되돌립니다. 숨긴 곡 번호는 `data/runtime/library-hidden.json`에 있습니다.

## 노래 길이와 재생목록

- **노래 길이**: 기본값은 짧게(약 2분 30초)이며, 만들기 화면에서 보통(약 3분 30초~4분) / 짧게 / 섞기(곡마다 정한 비율, 기본 30%만 짧게)를 고를 수 있습니다. 짧은 곡은 가사를 Intro, Verse, Chorus, Verse, Chorus, Outro 6구간으로만 쓰게 해서 줄입니다(SongYUE2는 구간 수만큼 만들기 때문). 연주곡은 SongYUE2의 구조 템플릿을 그대로 써서 길이가 바뀌지 않습니다.
- **재생목록**: 설정의 채널마다 재생목록을 하나 고르면(`재생목록 불러오기`) 업로드가 끝난 영상이 그 재생목록에 들어갑니다. 재생목록 권한(`youtube.force-ssl`)이 필요해서 이전에 연결한 채널은 한 번 다시 연결해야 합니다. 재생목록에 넣지 못해도 업로드는 성공으로 처리합니다.

## 노래 구성 목록 (Instruction)

설정 화면의 "노래 구성" 패널에서 랜덤 곡을 이루는 요소를 정합니다.

- **계절**: `자동`이면 오늘 날짜의 월로 계절을 정합니다(기본 봄 4-5, 여름 6-8, 가을 9-11, 겨울 12-3. `12-3`처럼 해를 넘기는 범위도 됩니다). 자동을 끄면 체크한 계절 중 하나를 무작위로 고릅니다.
- **목록 5개**: 노래 스타일(이야기), 보컬, 분위기, 장르, 앨범 화풍. 각각 `instruction/style.md`, `vocal.md`, `mood.md`, `genre.md`, `album.md`(파일 이름은 설정에서 바꿈)에 한 줄에 `- `로 하나씩 적힌 마크다운 파일입니다. 직접 고쳐도 되고, 항목마다 요청 글(비우면 LLM이 알아서)과 개수를 적고 **Generate**를 누르면 LLM이 그 개수만큼 만들어 파일에 씁니다.
- **곡 하나를 뽑는 방법**: 서버가 시작될 때 파일을 읽어 목록에 담아 두고(없는 파일은 기본 목록으로 만듭니다), 곡마다 스타일 + 보컬 + 분위기를 하나씩 고르고 계절을 정해 가사를 쓰고, 가사와 고른 장르로 스타일 프롬프트를 만들어 노래를 만들고, 가사와 앨범 화풍으로 앨범 그림을 만듭니다. 난수의 시드는 오늘 날짜와 시각(YYMMDDHHMM)이라 같은 시각에는 같은 결과입니다.
- **앨범 화풍 목록의 Generate**: `instructionalbum-cover` 폴더에 그림(jpg·png·webp)이 있으면 그 그림들을 Claude CLI로 하나씩 분석해(재료, 팔레트, 질감, 구도, 분위기) 그림에 해당하는 화풍 문구를 요청한 개수만큼 만듭니다. 임의로 만들지 않습니다. 폴더의 그림을 바꾸거나 추가하고 다시 Generate하면 바뀐 그림만 다시 분석합니다(분석 결과는 `data/runtime/album-reference-cache.json`). 각 화풍 문구는 350~700자 분량으로 재료·표현 방식, 팔레트(색 이름), 질감, 빛, 구도, 분위기를 구체적으로 적습니다. 그림 파일(PNG 텍스트, JPEG·WebP의 XMP·EXIF)에 그 그림을 만든 프롬프트가 남아 있으면 그림을 보지 않고 그 프롬프트를 씁니다(부정 프롬프트와 생성 설정은 뺍니다). 폴더에 그림이 하나도 없으면 평소처럼 요청 글이나 LLM이 알아서 만듭니다. 그림을 분석하려면 설정의 LLM이 Claude CLI여야 하고, 그렇지 않으면 이유를 알려 줍니다.
- **앨범 그림 모델**: 설정의 앨범 화풍 칸에서 ComfyUI로 앨범 그림을 만들 모델을 고릅니다(Z-Image Turbo, Krea2(기본), Qwen Image 2.1). 저장하면 다음 곡의 그림부터 바뀌며 서버를 다시 시작하지 않아도 됩니다. 고른 모델을 지금 쓸 수 없으면(파일이나 노드가 없음) 이유를 보여 주고 쓸 수 있는 다른 모델로 그립니다. Qwen Image 2.1은 ComfyUI v0.39 이상(`TextEncodeQwenImage21` 노드와 2.1용 VAE 지원)이 필요하며, 2026-10-10에 `C:ClaudeSongYUE2engineComfyUI`를 v0.39.1로 올렸습니다.
- 장르가 정해지면 스타일 후보는 1개만 만듭니다. 방향을 직접 입력하면 그 방향을 그대로 씁니다.
- 스타일·보컬·분위기 목록이 모두 비면 예전 `data/direction-pool.json`을 씁니다. 목록의 선택 결과는 시작 버튼을 누른 뒤 메시지에 한 줄로 보입니다.

## 트랙과 YouTube 채널

트랙은 5종입니다: `ko` 한국어 / `en` 영어 / `ja` 일본어 / `zh` 중국어 / `inst` 악기만. 순서는 이 순서로 고정입니다.

- 한국어도 다른 트랙처럼 체크를 해제할 수 있습니다(마지막 하나는 해제할 수 없음). 해제해도 한국어 가사는 영어·일본어·중국어 번역의 원본으로 쓰입니다.
- **5개 트랙이 모두 기본으로 체크**되어 있습니다. 중국어는 표준 중국어(간체)로 번역하며, 중국어 채널이 연결되기 전에는 곡만 만들고 업로드는 건너뜁니다.
- 채널은 **트랙마다 고정**으로 붙습니다(`settings.youtube.accounts[].role`). 라운드로빈이 아닙니다. 같은 트랙에 새 채널을 연결하면 이전 채널이 대체됩니다.
- 체크를 해제한 트랙은 생성과 업로드 모두 하지 않고, 채널이 연결되지 않은 트랙은 곡만 만듭니다.
- 한 곡의 모든 트랙은 앨범 표지 하나를 공유합니다(영어 가사로 장면을 만듭니다).

## 스타일 프롬프트

스타일은 SongYUE2가 글자 그대로 읽는 영어 문장입니다. 사용자가 보컬이 좋다고 한 프롬프트들을 기준 예시로 LLM에게 보여 줍니다(`server/services/llm.mjs`).

- 구조: `Style: <장르> with <따뜻하고 표현력 있는 보컬>, <악기>가 편곡을 이끈다, Vocals are <감정적인 보컬 묘사>, Tempo <템포·BPM>, emphasizing ..., Mood: <분위기>`
- 보컬은 **raw·soulful·intimate한 사람 목소리**, 편곡은 **성긴 실제 악기**, 분위기는 **깊이 있게** 쓰도록 안내합니다. 금지 단어는 없습니다(좋은 프롬프트에도 breathy, whispered가 들어 있음).
- 길이 제한은 사실상 없습니다(목표 550자, 방어선 1200자. SongYUE2는 4000자까지 받음).
- **랜덤 주제 풀**(`data/direction-pool.json`)의 보컬·분위기 문구가 스타일로 그대로 옮겨지므로, "가벼운·투명한·소년 같은" 같은 문구는 곡을 가볍게 만듭니다. 풀을 고칠 때 주의하세요.
- 영어·일본어·중국어 트랙은 같은 스타일에서 `Korean`만 지웁니다.
- 연주곡 스타일은 보컬 단어가 없어야 하며(들어 있는 후보는 버림), 따뜻한 실제 악기 편성의 태그형 예시(`Jazz ballad, slow unhurried tempo, ... warm piano sound, upright bass, soft brushed drums, gentle acoustic guitar`)를 기준으로 합니다.

## 연주곡(악기만)

- 연주곡 요청에는 **LoRA 하나가 항상** 붙습니다. 설정 화면에 SongYUE2에 설치된 LoRA 이름 목록(처음에는 `instrumental-cot-full-loras-ar_lora_inst_v3abc`, `instrumental`)을 등록하고, 만들기 화면에서 그중 하나와 **강도(0~2, 기본 1)** 를 고릅니다. 마지막에 쓴 값은 브라우저가 기억합니다. 보관함에서 연주곡을 다시 만들 때는 목록의 첫 번째가 강도 1로 쓰입니다.
- 마디 구조는 SongYUE2의 `instrumental.lrc`가 정합니다(이 프로젝트의 `data/instrumental-lyric.txt`는 같은 내용의 사본). 현재 `Intro → Verse 1 → Chorus → Verse 2 → Chorus → Bridge → Chorus → Outro`입니다.

## SongYUE2 엔진

요청에 `modelId`를 넣지 않으므로 SongYUE2의 기본값인 **YuE2 3B Q8_0(GGUF)** 이 쓰이고, SongYUE2 화면에서 고른 모델은 읽지 않습니다. LoRA가 없으면 audio.cpp, LoRA가 붙으면(연주곡) yue-server 엔진이 같은 Q8_0 모델 위에 어댑터를 얹어 돌립니다. steps는 8, cot는 `full`, 시드는 매번 랜덤입니다.

## LLM 설정

`.env`의 `LLM_PROVIDER`로 지정합니다.

| 값 | 필요한 것 |
|----|-----------|
| `claude-cli` | 이 PC에 로그인된 Claude CLI. API 키 불필요 |
| `codex-cli` | 이 PC에서 ChatGPT에 로그인된 Codex CLI. API 키 불필요 |
| `opencode-cli` | 이 PC에 로그인된 OpenCode CLI. API 키 불필요 |
| `ollama` | `LLM_ENDPOINT`와 `LLM_MODEL` 필수 |
| `anthropic` / `openai` / `gemini` | `LLM_API_KEY` 또는 `LLM_API_KEY_ENV` |

`claude-cli` → `codex-cli` → `opencode-cli` → `ollama` 순서로 실패하면 다음 제공자로 넘어갑니다. 설정에서 고른 제공자가 체인 맨 앞에 오며, endpoint나 model이 비어 있으면 체인에서 자동으로 빠집니다. 상단바에는 **실제로 답한** 제공자가 표시됩니다. Codex CLI는 프로젝트 파일과 분리된 임시 폴더에서 읽기 전용·ephemeral 모드로 실행되며, ChatGPT 계정 사용량 한도에 걸리면 다음 제공자로 넘어갑니다.

## YouTube 설정

`.env`에 아래 두 값을 넣습니다.

```
YOUTUBE_CLIENT_ID=...apps.googleusercontent.com
YOUTUBE_CLIENT_SECRET=GOCSPX-...
```

값은 [Google Cloud Console](https://console.cloud.google.com)에서 받습니다.

1. 프로젝트 생성 → **API 및 서비스 → 라이브러리** → `YouTube Data API v3` 사용
2. **OAuth 동의 화면** → 앱 이름·개발자 이메일 입력, 대상은 외부
3. **테스트 사용자**에 올릴 채널의 Google 계정을 등록 (테스트 상태에서는 필수)
4. **사용자 인증 정보 → 사용자 인증 정보 만들기 → 데스크톱 앱**
5. 생성된 클라이언트 ID/시크릿을 `.env`에 넣고 서버를 다시 시작

이후 설정 화면 → YouTube 업로드 → 트랙 줄의 **연결** → Google 로그인 → 승인 순으로 채널을 연결합니다.

### 여러 채널

브랜드 계정 채널을 씁니다. 개인 채널은 계정당 1개라 여러 개를 만들 수 없습니다. Google 로그인 화면에서 **업로드할 채널을 먼저 선택한 뒤** 승인해야 합니다. 선택한 채널이 토큰에 묶이므로, 트랙마다 한 번씩 연결합니다.

### 요청하는 권한

정확히 두 개입니다.

| 스코프 | 용도 |
|--------|------|
| `youtube.upload` | 업로드 자체 |
| `youtube.readonly` | 채널 이름/ID 조회 (`mine=true`는 이게 없으면 403을 뱉습니다) |

구독 목록·분석·댓글 등에는 접근하지 않습니다. 업로드 권한만 있어서 **이미 올라간 영상의 설정은 앱에서 바꿀 수 없습니다**(YouTube Studio에서 직접 바꿉니다).

### 업로드되는 내용

- 제목은 곡 제목, 설명은 제목 + 가사(연주곡은 제목 + 안내 문구), 공개 상태는 설정값입니다.
- **아동용이 아님**(`selfDeclaredMadeForKids: false`)으로 올립니다. 이 값을 넣기 전에 올라간 영상은 채널 기본값을 따릅니다.
- **AI 사용 공개**(`status.containsSyntheticMedia: true`, 영상에 "Made with AI" 표시)와 **구독자 알림 끄기**(`notifySubscribers=false`)를 설정에서 켜고 끌 수 있습니다. 기본은 AI 공개 켜짐, 구독자 알림 꺼짐입니다. AI 공개를 끄면 필드를 보내지 않습니다(반대로 주장하지 않음). 이 값을 넣기 전에 올라간 영상은 Studio에서 직접 바꿉니다.
- 태그는 스타일 문장 전체가 아니라 **장르 키워드 하나 + `melody`/`instrumental`** 입니다(YouTube 태그는 전체 500자를 넘으면 `invalid video keywords`로 거절됩니다).
- mp4만 올립니다. mp3·wav는 만들기만 하고 올리지 않습니다.

### 알아둘 것

- 테스트 상태의 갱신 토큰은 **7일 후 만료**됩니다. 업로드가 `invalid_grant`로 실패하면 설정에서 채널을 다시 연결합니다
- **API 할당량**은 프로젝트 단위입니다. 업로드 1건의 비용이 문서마다 1,600 units(하루 약 6건) 또는 100(2025-12 이후 별도 하루 100건 버킷)으로 갈립니다. 실제 한도는 Cloud Console의 YouTube Data API v3 → 할당량에서 확인합니다
- **채널별 일일 업로드 한도**는 별개입니다. 한국어 채널에서 24시간에 약 9~10곡을 올린 뒤 `uploadLimitExceeded`("올릴 수 있는 동영상 수 초과")가 났습니다. 한도는 롤링으로 풀리고, 휴대폰 인증 여부에 따라 다르다고 알려져 있습니다. 앱은 한 채널이 한도에 걸려도 다른 채널은 따로 진행합니다
- `.env`와 `data/runtime/`은 git에 커밋되지 않습니다

## 출력

곡은 `{MUSIC_OUTPUT_ROOT}\YYMMDD-{번호}.{mp4|wav|mp3}`로 저장되고, 같은 이름의 `-lyric.txt`, `-style.txt`가 나란히 놓입니다. 제목은 `output/.songs.json` 색인에 모입니다.

번호는 날짜마다 1부터 시작하고 영상·가사·스타일·보관 폴더의 파일을 모두 세어 절대 겹치지 않게 합니다. 그날의 최고 번호는 `data/runtime/serial.json`에도 기억합니다.

mp4는 SongYUE2에 wav로만 만든 뒤 이 앱이 표지를 입혀 ffmpeg로 합성합니다. 표지는 `COVER_SOURCES` 순서(기본 ComfyUI → Pixabay 무료 사진 → 생성 그래픽)로 만들고, ComfyUI는 Krea 2 Turbo를 우선 씁니다. **Krea2 생성 원본은 1280×1280 정사각형**이고, 최종 mp4도 원본 전체를 가운데에 놓고 같은 그림을 확대한 흐림 배경으로 채운 **1024×1024 정사각형** 영상입니다(약 1.05 megapixels). 보관함 카드의 표지 영역도 카드 폭에 맞춰 정사각형(1:1)으로 표시합니다. YouTube는 정사각형 또는 세로 화면비에 3분 이하인 영상을 Shorts로 분류합니다. 그림의 **화풍은 곡마다 다릅니다**: `data/art-styles.json`의 화풍 30개(수채화, 유화, 우키요에, 수묵화, 필름 사진, 클레이, 네온 등) 중 하나가 곡의 시드로 정해져 그림 프롬프트에 들어갑니다. 한 곡의 모든 트랙은 같은 그림이므로 같은 화풍이고, 보관함의 "앨범 사진 새로 만들기"는 새 시드라 화풍도 새로 뽑힙니다. 표지에 글자가 그려지지 않도록 장면 묘사는 영어 가사로 만들며 간판·글자류 소재는 걸러 냅니다.

업로드가 성공하면 `settings.youtube.afterUpload`(keep/move/delete)에 따라 로컬 파일을 정리합니다. `move`는 영상과 가사·스타일 txt, 제목을 보관 폴더로 함께 옮기고, 보관함은 출력 폴더와 보관 폴더를 함께 보여 줍니다. 어떤 곡이 어느 영상으로 올라갔는지는 `data/runtime/uploads.json`에 남습니다(같은 곡을 두 번 올리지 않는 기준).

## 프로젝트 구조

```
server/
  index.mjs               HTTP 라우팅, YouTube 업로드, 보관함·자원 상태 API
  env.mjs                 .env 로딩
  songyue/                SongYUE2 연동 (클라이언트, 작업 관리, 요청 정규화·LoRA, 출력 경로, 사이드카)
  services/
    llm.mjs               제공자 fallback 체인, 가사/스타일(5후보)/번역(en·ja·zh) 프롬프트
    llm-cli.mjs           claude / codex / opencode CLI 호출
    auto-song.mjs         랜덤 준비 + 곡마다 새로 쓰기 + 다국어 큐잉, 트랙 정의
    direction-pool.mjs    랜덤 주제 조합
    settings.mjs          settings.json / secrets.json 분리 저장, 연주곡 LoRA 목록
    cover-art.mjs         앨범 표지 생성 (ComfyUI 모델 프로필, 그림 프롬프트)
    art-style.mjs         곡마다 화풍 하나 고르기
    song-video.mjs        곡마다 표지 하나 공유, 합성 연결
    video-compose.mjs     ffmpeg 합성
    youtube.mjs           업로드 (아동용 아님, 태그)
    youtube-oauth.mjs     OAuth 인가/토큰/채널 조회
    library.mjs           보관함 목록
    library-edit.mjs      제목·가사·스타일 수정
    library-upload.mjs    보관함 수동 업로드 (트랙 → 채널, 이동)
    upload-registry.mjs   업로드 이력
    regenerate.mjs        노래 다시 만들기, 가사로 트랙 판별
    after-upload.mjs      업로드 후 파일 정리
    browse.mjs            서버사이드 폴더 탐색
src/
  pages/                  CreatePage, QueuePage, LibraryPage, SettingsPage
  components/             Topbar, PlayerBar, JobList, FolderPicker*, Sidebar, Toggle, StatusBadge
  api.ts                  서버 호출
  types.ts                트랙·설정·작업 타입
data/
  direction-pool.json     랜덤 주제 문구
  art-styles.json         앨범 그림의 화풍 30개
  instrumental-lyric.txt  연주곡 마디 구조 (SongYUE2 instrumental.lrc의 사본)
  runtime/                설정·시크릿·작업·업로드 이력 (gitignore)
memory-bank/              프로젝트 기억 (STATE / active-context / CACHE / knowledge)
todo.md                   남은 일 · 판단이 필요한 것
progress.md               진행 상황과 검증되지 않은 부분
revision.md               커밋 단위 변경 이력
```

## 참고

- `AGENTS.md` — 에이전트용 작업 규칙과 명령
- `todo.md` / `progress.md` / `revision.md` — 남은 일, 현재 상태, 변경 이력
- `memory-bank/knowledge/` — 축적된 패턴·규칙·트러블슈팅
- SongYUE2 API 규격은 `C:\Claude\SongYUE2\README.md`가 기준
- 시각/디자인 레퍼런스는 `C:\Claude\AI-MusicProbe`
