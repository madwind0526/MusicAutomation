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
