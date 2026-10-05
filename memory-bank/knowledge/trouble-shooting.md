# Troubleshooting

## 다크 테마 다이얼로그에서 `<audio controls>`가 흰 판으로 보임 (Edge)
- **환경:** Windows, Microsoft Edge, 다크 테마 모달(`LibraryPage.tsx`의 곡 재생 다이얼로그).
- **원인:** Edge의 네이티브 오디오 컨트롤 바는 라이트 시스템 배경으로 그려지고, CSS로 오버라이드가 안 됨.
- **해결:** `<audio>`는 숨겨서 재생 엔진으로만 쓰고, 재생/일시정지/탐색 바를 직접 그리는 `AudioBar` 컴포넌트로 대체 (`src/pages/LibraryPage.tsx`).

## Vite가 `http://127.0.0.1:PORT`에서 연결 거부
- **환경:** Windows, Vite dev 서버.
- **원인:** `server.host`를 명시하지 않으면 Vite가 IPv6 루프백(`[::1]`)에만 바인딩되어, IPv4 주소로 접속하는 브라우저/도구가 연결을 거부당함.
- **해결:** `vite.config.ts`에서 `server.host: "127.0.0.1"`을 명시적으로 지정 (`0.0.0.0`으로 바꾸면 LAN에도 노출됨).

## 사이드카(가사/스타일 txt)가 가끔 통째로 빠짐 (2026-09-30 조치)
- **증상:** `output/260930-3.mp4` 등 일부 곡에 `-lyric.txt`/`-style.txt`가 아예 없음.
- **원인 추정:** `writeSongSidecars`는 모든 곡마다 무조건 호출되고 실패해도 `result.sidecarError`(메모리에만 존재, 로그 없음)로만 기록됨. `dev:api`가 `node --watch`로 실행되므로 서버 코드를 저장할 때마다 프로세스가 재시작되는데, SongYUE2가 음원 파일을 이미 디스크에 쓴 직후 - 사이드카 저장 콜백이 실행되기 전에 재시작이 끼어들면 음원만 남고 사이드카는 유실된다. 사이드카 없는 곡들의 생성 시각이 활발히 코드를 고치던 시간대와 겹쳐 이 가설을 뒷받침함.
- **조치:** `server/songyue/job-manager.mjs`의 sidecar 저장 catch 블록에 `console.error`를 추가해, 재발 시 콘솔에서 바로 원인(어떤 stem에서 어떤 에러로 실패했는지)을 확인할 수 있게 함. 근본적으로 재발을 막으려면 job 상태를 디스크에 영속화해야 하지만 그건 별도 작업.

## 작업 오류 사유가 화면에 항상 "실패했습니다"로만 나옴 (2026-09-30 수정)
- **원인:** `toPublicError`는 `{error, code}`를 돌려주는데 `client-view.mjs`의 `toClientJob`이 `job.error.message`를 읽어 항상 빈 값이었다.
- **해결:** `job.error?.error ?? job.error?.message`로 읽는다. 오류 객체를 새로 만들거나 읽을 때는 필드 이름이 `error`임을 기억할 것.

## 탐색기에 슬래시 경로를 넘기면 엉뚱한 폴더가 열림 (Windows)
- **증상:** `explorer.exe C:/a/b`가 문서 폴더를 연다. **해결:** `path.resolve()`로 네이티브(백슬래시) 경로로 바꿔서 넘긴다.

## YouTube 연결 중 `403 insufficient authentication scopes` (2026-10-02 수정)
- **환경:** YouTube Data API v3, 계정 연결 시 `channels.list?part=snippet&mine=true` 호출.
- **원인:** `youtube.upload`만 요청한 토큰은 `mine=true`를 처리하지 못한다. 업로드 스코프는 채널 메타데이터를 읽을 권한이 없다.
- **해결:** `youtube.readonly`를 추가 (`server/services/youtube-oauth.mjs`의 `REQUESTED_SCOPES`). 정확히 두 개만 요청한다.

## OAuth 동의 화면이 `invalid_scope`로 거절됨 (`youtube.channel`)
- **증상:** `400 invalid_scope. Some requested scopes were invalid. valid=[...upload, ...readonly], invalid=[.../auth/youtube.channel]`
- **원인:** `https://www.googleapis.com/auth/youtube.channel` 같은 스코프는 **존재하지 않는다.** 실제로는 `youtube`, `youtube.readonly`, `youtube.upload`, `youtube.force-ssl`, `youtubepartner`, `ytanalytics.readonly` 뿐이다.
- **교훈:** YouTube 스코프 이름을 기억으로 지어내지 말고, Google이 알려주는 `valid=[...]` 목록을 그대로 신뢰할 것. 스코프를 늘릴 때는 공식 목록을 먼저 확인한다.

## 계정 연결 시 "접근할 수 있는 YouTube 채널이 없습니다"
- **원인:** `channels.list`의 `mine=true`는 **인증된 신원의 기본 채널 1개만** 돌려주며 브랜드 계체를 열거하지 않는다. `brandAccount=true` 같은 옵션이 없다. 브랜드 계정만 가진 Google 계정은 빈 목록이 온다. (`managedByMe`는 YouTube Content Owner용이라관关)
- **해결:** Google 로그인 화면에서 **업로드할 채널을 먼저 선택한 뒤** 승인하도록 안내한다. 선택한 채널이 토큰에 묶이므로, 채널마다 "계정 추가"를 한 번씩 눌러 각각 연결한다. 채널 ID를 알고 있다면 `channels.list?part=snippet&id=UC...`로 직접 조회할 수 있다.
- **함정:** 그래서 OAuth 후 "채널 선택 UI"를 띄우는 설계는 불가능하다. `mine=true`는 최대 1개만 준다.

## 체크박스가 화면 크기만큼 커짐
- **원인:** `styles.css`에 **같은 선택자가 두 번** 정의돼 있었다. `.account-check`(18px 체크박스)와, 실은 삭제된 빈 상태 스타일(`.account-empty` 본문: `padding: 34px 24px` + dashed border)이 `.account-check`로 잘못 붙어 있던 것. 뒤쪽 규칙이 이겨서 체크박스가 컨테이너로 부풀었다.
- **동반 증상:** 같은 파일에 죽은 `.account-card` 규칙이 남겨져 있었는데 실제 마크업은 `.account-row`였다. 그_rule이 없어 행이 세로로 쌓였다.
- **해결/규칙:** 컨트롤 크기나 배치가 이상하면 **먼저 `styles.css`에서 그 클래스 이름이 몇 번 정의되는지 센다** (2번 이상이면 뒤쪽이 앞쪽을 덮어쓰는 중). 마크업에서 안 쓰는 클래스는 삭제해서 이 함정을 없앤다. CSS를 고칠 때 `delete-button`처럼 다른 페이지가 쓰는 클래스 규칙을 지우지 않도록 사용처를 먼저 확인할 것.

## YouTube 업로드 `invalid video keywords` (400)
- **원인:** 태그를 [스타일 문장 전체, "melody"]로 보냈는데 스타일이 500자를 넘으면(새 프롬프트는 480~650자) YouTube의 태그 전체 500자 한도에 걸린다. 한도는 쉼표 포함 전체 길이다.
- **해결:** 태그는 장르 키워드 하나(30자 이내) + `melody`/`instrumental`만 쓴다(`styleTags`).

## YouTube 업로드 `uploadLimitExceeded` ("올릴 수 있는 동영상 수 초과")
- **원인:** API 할당량이 아니라 **채널의 일일 업로드 한도**다. 한국어 채널에서 24시간 약 9~10곡 뒤에 발생했다. 한도는 롤링으로 풀린다.
- **대응:** 그 채널의 나머지 곡은 건너뛰고(같은 오류가 반복된다) 다른 채널은 계속한다. 휴대폰 인증 등으로 한도가 달라진다고 알려져 있다.

## 렌더링 중 "SongYUE2 서버에 연결할 수 없습니다"
작업 하나가 실패하고(다른 작업은 성공), 재시도하면 성공한다. SongYUE2 재시작이나 일시 행으로 보이며 원인은 확인하지 못했다. 상단바의 자원 모니터와 "음악 생성 중" 표시로 SongYUE2가 응답하는지 볼 수 있다. 서버 코드 수정으로 API를 재시작해도 같은 증상이 아니라 "서버가 재시작되어 작업이 중단되었습니다"가 나온다.

## 셸 `node -e "..."`가 파일을 망가뜨림
큰따옴표 안의 `${...}`와 백틱은 bash가 먼저 풀어 `command not found`가 나고, 템플릿 리터럴이 빈 문자열로 바뀐 채 파일에 저장된다. 코드 변경은 `.cjs` 스크립트를 파일로 만들어 실행하거나 Edit 도구를 쓴다. 정규식 안의 백슬래시도 같은 이유로 사라진다.

## SongYUE2 자체 표지는 서버를 재시작해야 바뀐다
`backend/cover-art.mjs`는 ESM이라 서버 시작 때 한 번 읽는다. 파일을 고쳐도 실행 중인 SongYUE2는 옛 코드를 쓴다. 다만 이 앱이 만드는 영상의 표지는 이 앱이 ComfyUI(Krea2)로 직접 만들어 합성하므로 영상으로는 구분되지 않는다.

## "SongYUE2 서버에 연결할 수 없습니다"의 원인: fetch의 5분 헤더 제한 (해결)
- **원인:** SongYUE2의 `/api/external/generate`는 곡이 끝나야 응답한다. Node의 기본 `fetch`(undici)는 응답 헤더가 5분(300초) 안에 오지 않으면 `fetch failed`(HeadersTimeoutError)로 끊고, 클라이언트가 이것을 "연결할 수 없습니다"로 바꿨다. 5분 넘게 걸리는 곡(일본어, 긴 곡, GPU가 바쁠 때)이 이렇게 실패했고, **SongYUE2는 요청이 끊긴 뒤에도 계속 렌더링한다**(`/api/generate/status`가 `active: true`, GPU 100%).
- **해결:** `server/songyue/long-fetch.mjs`(node:http, 응답 시간제한 없음)를 `SongYueClient`의 기본 전송으로 쓴다. 취소(AbortSignal)는 그대로 동작한다.
- **고아 wav:** 요청이 끊기거나 서버가 재시작돼도 SongYUE2는 우리가 지정한 `output\YYMMDD-N.wav`에 결과를 저장한다. 작업이 이미 끝난(실패한) 뒤라 mp4·가사·스타일이 없는 wav만 남는다. 같은 곡은 재시도로 다시 만들어지므로 보통 지워도 되고, 마음에 들면 곡으로 되살릴 수 있다.
- **재시도 전에 확인:** SongYUE2가 아직 렌더링 중이면(`/api/generate/status`의 `active`) 끝날 때까지 기다린 뒤 재시도한다.

## 번역 결과가 비어 나옴
중국어 번역에서 LLM이 `lyrics`를 비워 보낸 일이 있다(그 곡이 통째로 건너뛰어짐). 비어 있으면 다시 요청한다(최대 3번, 두 번째부터 "가사가 비어 있었다"고 알려 줌).
