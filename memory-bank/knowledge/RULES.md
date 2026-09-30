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
