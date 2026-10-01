# MusicAutomation

SongYUE2로 음악을 만들고, 표지를 입혀 mp4로 합성하고, 트랙별 YouTube 채널에 올리는 로컬 자동화 앱입니다.
방향만 입력하면 가사·스타일 준비부터 생성, 표지 제작, 업로드, 파일 정리까지 한 번에 진행합니다.

## 포트

| 포트 | 용도 | 비고 |
|------|------|------|
| 4311 | SongYUE2 API | **다른 프로젝트**. 이 앱은 HTTP로만 호출하며 절대 죽이지 않습니다 |
| 4312 | MusicAutomation API | Vite 개발 서버가 `/api`를 여기로 프록시 |
| 5181 | MusicAutomation UI | `http://127.0.0.1:5181` |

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
stop.bat       :: 4312/5181 과 이 앱의 Electron/Node 프로세스만 종료합니다 (4311 은 untouched)
```

실행 후 `http://127.0.0.1:5181` 을 엽니다.

`dev:api`가 `node --watch`로 돌기 때문에 서버 코드를 저장하면 API가 재시작됩니다. 진행 중이던 작업은 "중단됨" 으로 복원되고 큐에서 다시 시도할 수 있습니다.

## 명령

| 명령 | 하는 일 |
|------|---------|
| `npm run dev` | API(`node --watch`) + Vite 개발 서버를 동시에 실행 |
| `npm run build` | `tsc -b` 후 Vite 프로덕션 번들 생성 |
| `npm start` | 빌드된 `dist/` 를 서빙하며 API 서버만 실행 |
| `npm run typecheck` | 타입 검사만 |
| `npm run check` | 서버 파일 전부 `node --check` 문법 검사 |
| `npm test` | `check` + 전체 테스트 (현재 203개) |

커밋 전에는 최소 `npm run typecheck`와 `npm test`를 돌립니다.

## 화면

- **만들기** — 방향 입력(또는 랜덤 모드), 트랙 선택(한국어/영어/일본어/연주곡), 가사·스타일 준비, 곡 수, LoRA, 후처리, 저장 폴더, YouTube 채널 선택
- **큐** — 진행 중이거나 끝난 작업 목록. 재생, 폴더 열기, 업로드, 자세히, 취소, 다시 시도
- **보관함** — 완성된 곡 목록. 표지 교체, 편집, 재생, YouTube 업로드, 보관 폴더로 이동
- **설정** — LLM, 출력 폴더, 연주곡 LoRA, YouTube 채널 연결, 업로드 후 처리

### 랜덤 모드

만들기 화면의 랜덤 토글을 켜고 시작 버튼을 누르면 한 번에 끝까지 갑니다.

1. 방향이 비어 있으면 `data/direction-pool.json`에서 주제 조합(LLM 호출 없음)
2. 가사·스타일 준비
3. 선택한 트랙 수만큼 곡 생성
4. 표지 제작 후 mp4 합성
5. 트랙별 채널로 업로드

버튼은 하나지만 랜덤 모드일 때는 준비 단계가 화면에 계속 표시되고, 준비된 내용도 폼에 채워지므로 그대로 검토할 수 있습니다.

## 트랙과 YouTube 채널

트랙은 4종입니다: `ko` 한국어 / `en` 영어 / `ja` 일본어 / `inst` 연주곡.

채널은 **트랙마다 고정**으로 붙습니다(`settings.youtube.accounts[].role`). 라운드로빈이 아닙니다.

- 체크를 해제한 트랙은 생성과 업로드 모두 하지 않습니다
- 채널이 아직 연결되지 않은 트랙은 곡만 만들고 업로드는 건너뜁니다
- 같은 트랙에 새 채널을 연결하면 이전 채널이 대체됩니다

한 배치의 네 트랙은 앨범 표지 하나를 공유합니다.

## LLM 설정

`.env`의 `LLM_PROVIDER`로 지정합니다.

| 값 | 필요한 것 |
|----|-----------|
| `claude-cli` | 이 PC에 로그인된 Claude CLI. API 키 불필요 |
| `codex-cli` | 이 PC에서 ChatGPT에 로그인된 Codex CLI. API 키 불필요 |
| `opencode-cli` | 이 PC에 로그인된 OpenCode CLI. API 키 불필요 |
| `ollama` | `LLM_ENDPOINT`와 `LLM_MODEL` 필수 |
| `anthropic` / `openai` / `gemini` | `LLM_API_KEY` 또는 `LLM_API_KEY_ENV` |

`claude-cli` → `codex-cli` → `opencode-cli` → `ollama` 순서로 실패하면 다음 제공자로 넘어갑니다. 설정에서 고른 제공자가 체인 맨 앞에 오며, endpoint나 model이 비어 있으면 체인에서 자동으로 빠집니다. Codex CLI는 프로젝트 파일과 분리된 임시 폴더에서 읽기 전용·ephemeral 모드로 실행됩니다.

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

이후 설정 화면 → YouTube 자동 업로드 → **계정 추가** → Google 로그인 → 승인 순으로 채널을 연결합니다.

### 여러 채널

브랜드 계정 채널을 씁니다. 개인 채널은 계정당 1개라 여러 개를 만들 수 없습니다.

Google 로그인 화면에서 **업로드할 채널을 먼저 선택한 뒤** 승인해야 합니다. 선택한 채널이 토큰에 묶이므로, 채널마다 "계정 추가"를 한 번씩 눌러 각각 연결합니다.

### 요청하는 권한

정확히 두 개입니다.

| 스코프 | 용도 |
|--------|------|
| `youtube.upload` | 업로드 자체 |
| `youtube.readonly` | 채널 이름/ID 조회 (`mine=true`는 이게 없으면 403을 뱉습니다) |

구독 목록·분석·댓글 등에는 접근하지 않습니다.

### 알아둘 것

- 테스트 상태의 갱신 토큰은 **7일 후 만료**됩니다. 만료되면 다시 "계정 추가"로 승인합니다
- 할당량은 프로젝트 단위입니다(기본 하루 10,000 units, 업로드 1건 약 1,600)
- `.env`와 `data/runtime/`은 git에 커밋되지 않습니다

## 출력

곡은 `{MUSIC_OUTPUT_ROOT}\YYMMDD-{번호}.{mp4|wav|mp3}`로 저장되고, 같은 이름의 `-lyric.txt`, `-style.txt`가 나란히 둡니다. 제목은 `output/.songs.json` 색인에 모입니다.

번호는 날짜마다 1부터 시작하고 영상·가사·스타일·보관 폴더의 파일을 모두 세어 절대 겹치지 않게 합니다. 그날의 최고 번호는 `data/runtime/serial.json`에도 기억합니다.

mp4는 SongYUE2에 wav로만 만든 뒤 MusicAutomation이 표지를 입혀 ffmpeg로 합성합니다. 표지는 `COVER_SOURCES` 순서(기본 ComfyUI → Pixabay 무료 사진 → 생성 그래픽)로 만듭니다.

업로드가 성공하면 `settings.youtube.afterUpload`(keep/move/delete)에 따라 로컬 파일을 정리합니다. 가사·스타일 txt는 항상 남습니다.

## 프로젝트 구조

```
server/
  index.mjs               HTTP 라우팅, YouTube 업로드, 보관함 API
  env.mjs                 .env 로딩
  songyue/                SongYUE2 연동 (클라이언트, 작업 관리, 출력 경로, 사이드카)
  services/
    llm.mjs               제공자 fallback 체인, 가사/스타일/번역
    auto-song.mjs         랜덤 준비 + 다국어 큐잉, 트랙 정의
    settings.mjs          settings.json / secrets.json 분리 저장
    job-*                 (songyue/job-manager.mjs 참고)
    cover-art.mjs         앨범 표지 생성
    song-video.mjs        트랙 묶음의 표지 공유
    video-compose.mjs     ffmpeg 합성
    youtube.mjs           업로드
    youtube-oauth.mjs     OAuth 인가/토큰/채널 조회
    library.mjs           보관함 목록
    library-upload.mjs    보관함 수동 업로드
    upload-registry.mjs   업로드 이력
    after-upload.mjs      업로드 후 파일 정리
    browse.mjs            서버사이드 폴더 탐색
    direction-pool.mjs    랜덤 주제 조합
src/
  pages/                  CreatePage, QueuePage, LibraryPage, SettingsPage
  components/             JobList, FolderPicker*, Sidebar, Toggle, StatusBadge
  api.ts                  서버 호출
  types.ts                트랙·설정·작업 타입
data/
  direction-pool.json     랜덤 주제 문구
  instrumental-lyric.txt  연주곡 가사
  runtime/                설정·시크릿·작업·업로드 이력 (gitignore)
memory-bank/              프로젝트 기억 (STATE / active-context / CACHE / knowledge)
```

## 참고

- `AGENTS.md` — 에이전트용 작업 규칙과 명령
- `memory-bank/knowledge/` — 축적된 패턴·규칙·트러블슈팅
- SongYUE2 API 규격은 `C:\Claude\SongYUE2\README.md`가 기준
- 시각/디자인 레퍼런스는 `C:\Claude\AI-MusicProbe`
