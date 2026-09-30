# Troubleshooting

## 다크 테마 다이얼로그에서 `<audio controls>`가 흰 판으로 보임 (Edge)
- **환경:** Windows, Microsoft Edge, 다크 테마 모달(`LibraryPage.tsx`의 곡 재생 다이얼로그).
- **원인:** Edge의 네이티브 오디오 컨트롤 바는 라이트 시스템 배경으로 그려지고, CSS로 오버라이드가 안 됨.
- **해결:** `<audio>`는 숨겨서 재생 엔진으로만 쓰고, 재생/일시정지/탐색 바를 직접 그리는 `AudioBar` 컴포넌트로 대체 (`src/pages/LibraryPage.tsx`).

## Vite가 `http://127.0.0.1:PORT`에서 연결 거부
- **환경:** Windows, Vite dev 서버.
- **원인:** `server.host`를 명시하지 않으면 Vite가 IPv6 루프백(`[::1]`)에만 바인딩되어, IPv4 주소로 접속하는 브라우저/도구가 연결을 거부당함.
- **해결:** `vite.config.ts`에서 `server.host: "127.0.0.1"`을 명시적으로 지정 (`0.0.0.0`으로 바꾸면 LAN에도 노출됨).

## 미해결 항목 (원인 미확인)
- `output/260930-3.mp4`, `-4`, `-5`, `-8`에 `-lyric.txt`/`-style.txt` 사이드카가 없음. 연주곡 모드라 가사가 없는 것인지, 저장 단계에서 실패한 것인지 미확인 — 다음에 재현 시 `server/songyue/sidecar.mjs` 호출 경로를 로그로 확인할 것.
