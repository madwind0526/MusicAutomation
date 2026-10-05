# Rules

## 포트는 중앙에서만 배정
API 4312, Vite UI 5181, SongYUE2 4311 — 전부 `C:\Claude\PORTS.md`에 등록된 값. 변경 시 반드시 그 표부터 갱신.

## Vite host는 반드시 명시적 IPv4
`vite.config.ts`에서 `host: "127.0.0.1"`을 명시하지 않으면 Vite가 `[::1]`(IPv6 루프백)에만 바인딩되어 `http://127.0.0.1:5181`이 거부된다. LAN(모바일 등)에서 접속하려면 `0.0.0.0`으로 바꿔야 하며, 작업 후 다시 `127.0.0.1`로 되돌릴 것 — API 서버(`server/index.mjs`)는 `127.0.0.1` 그대로 둬도 된다 (Vite가 서버 프로세스 내부에서 프록시하므로 LAN 노출 불필요).

## 시크릿은 settings.json과 분리 저장
`data/runtime/settings.json`에는 비민감 설정(provider 이름, 계정 라벨 등)만 두고, API 키·OAuth client secret·refresh token은 `data/runtime/secrets.json`에 별도 저장한다 (`server/services/settings.mjs`). 두 파일 모두 `.gitignore`에 포함되어야 함 — 커밋 전 `git status`로 반드시 확인.

## strictPort 필수
Vite/API 서버 모두 `strictPort: true` 또는 고정 포트로 실행한다. 포트 충돌 시 다른 포트로 슬라이드되면 `start.bat`/`stop.bat`가 엉뚱한 포트를 죽이게 되므로 조용히 넘어가지 말고 실패해야 한다.

## YouTube 업로드는 트랙별 고정 채널
채널 선택은 라운드로빈이 아니라 트랙(ko/en/ja/inst) 고정 매핑이다 - `settings.youtube.accounts[].role`, 언어당 계정 1개(`upsertYoutubeAccount`가 같은 role의 이전 계정을 대체), 조회는 `accountForRole()`. 새 트랙을 추가하면 `ACCOUNT_ROLES`(settings.mjs), `SONG_LANGUAGES`(auto-song.mjs, src/types.ts) 세 곳을 같이 고칠 것.

## 업로드 후 로컬 파일 처리
`settings.youtube.afterUpload`(keep/move/delete) + `moveFolder`. `applyAfterUpload()`(server/services/after-upload.mjs)는 YouTube 업로드가 성공(videoId 있음)한 mp4만 처리하고, 가사·스타일 txt는 항상 남긴다. 예외를 던지지 않고 실패는 result.localError에 기록한다(이미 공개된 영상을 업로드 실패로 바꾸지 않기 위해). 이동은 드라이브가 다르면 rename이 EXDEV로 실패하므로 copy+delete로 대체한다. mp3/wav는 애초에 업로드하지 않으니 건드리지 않는다.

## YouTube 할당량은 프로젝트 단위
채널·구글 계정 수와 무관하게 OAuth 클라이언트가 속한 Cloud 프로젝트 하나에 하루 합계(기본 10,000 units, 업로드 1건 약 1,600)가 적용된다. 테스트 상태 동의 화면의 갱신 토큰은 7일 뒤 만료되므로 프로덕션 게시가 필요하다.

## YouTube OAuth 스코프는 정확히 둘
`youtube.upload` + `youtube.readonly`만 요청한다. 업로드 스코프만으로는 `channels.list?mine=true`가 403 `insufficient authentication scopes`로 막힌다. 스코프 이름을 기억으로 만들어 쓰지 말 것 — `youtube.channel` 같은 이름은 실재하지 않아 동의 화면 전체가 `invalid_scope`로 거절된다. 브랜드 계체는 `mine=true`로 열거되지 않으므로, Google 로그인 화면에서 채널을 먼저 고르도록 안내한다.

## CSS 선택자는 한 곳에서만 정의
하나의 클래스를 `styles.css`에 두 번 정의하면 뒤쪽이 앞쪽을 조용히 덮어쓴다(체크박스가 컨테이너 크기로 부풀거나, 행이 세로로 쌓이는 형태로 나타난다). 컨트롤 크기·배치 버그를 만나면 먼저 그 클래스 이름의 정의 개수를 센다. 마크업에서 사용하지 않는 클래스 규칙은 삭제한다. 다른 페이지가 쓰는 공용 클래스는 사용처를 확인하고 지우기 전에 판단할 것.

## 생성 중에는 server/ 코드를 고치지 않는다
`node --watch`가 API를 재시작해 진행 중인 작업이 "중단됨"으로 바뀌고, 큐에 등록하던 곡은 사라질 수 있다. 서버 파일을 고치기 **전에** `GET /api/jobs`로 진행 중(generating/queued/uploading) 작업이 0개인지 확인하고, 확인과 수정을 한 명령으로 묶지 않는다(확인 결과를 보고 판단할 수 있어야 한다). 문서·테스트·`src/`는 재시작을 일으키지 않는다. 중단됐다면 `POST /api/jobs/:id/retry`로 같은 설정으로 다시 넣는다.

## 스타일 프롬프트는 길이를 제한하지 않는다
사용자가 길이 제한을 풀기로 했다. 목표 550자·방어선 1200자(SongYUE2는 4000자까지 받음)만 두고, 새 범위나 목표(예: 연주곡 150~320자)를 임의로 넣지 않는다. 금지 단어 규칙도 만들지 않는다 — 사용자가 좋다고 한 프롬프트에도 breathy, whispered, close-mic'd가 들어 있고, LLM은 금지를 지키지도 않는다.

## 곡 품질은 방향 문구와 보컬 묘사가 좌우한다
랜덤 주제 풀의 보컬·분위기 문구는 스타일 프롬프트로 그대로 옮겨진다. "투명하고 가벼운", "소년 같은 맑은", "밝고 경쾌한" 같은 문구는 곡을 가볍고 AI처럼 만든다. 보컬은 raw·soulful·intimate한 사람 목소리, 편곡은 성긴 실제 악기, 분위기는 깊게 쓰도록 안내한다. 장르는 품질과 상관없다(사용자 확인).

## 사용자가 확인한 취향은 규칙으로 고정하지 않는다
연주곡 프롬프트 형식은 LLM이 지시와 달리 긴 문장으로 써도 곡이 좋다는 평가를 받았다. 평가가 좋으면 지시를 더 조이지 않는다.
