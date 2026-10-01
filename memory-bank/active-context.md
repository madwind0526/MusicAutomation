# Active Context

- Codex CLI 제공자 추가 완료: Claude CLI → Codex CLI → OpenCode CLI → Ollama fallback. Codex로 한국어 가사·영어/일본어 번역 후 MP4 3곡(261002-7~9) 실제 생성, AI 다듬기+Mastering-1 적용·업로드 보류 확인.
- 트랙 4종(한국어/영어/일본어/악기만) 구조, 트랙별 전용 YouTube 채널(role → accountForRole). 체크 안 한 트랙은 생성·업로드 안 함, 채널 미연결 트랙은 곡만 만듦.
- 채널 4개 모두 연결 완료(EndlessWhisper=ko / WindyDays=en / UnspokenWord=ja / UnspokenEchoes=inst). 실제 업로드 10건이 `data/runtime/uploads.json`에 기록됨.
- 랜덤 모드는 한 번만 눌러 주제 조합 → 가사·스타일 → 트랙별 생성 → 표지 → 업로드까지 진행. `runSubmit(form)` 스냅샷 경로를 쓰므로 React state 갱신 전에 제출된다.
- YouTube OAuth는 `youtube.upload` + `youtube.readonly` 두 개만 요청. 테스트 상태 갱신 토큰은 7일 만료라 만료되면 설정에서 다시 "계정 추가".
- 작업 큐는 data/runtime/jobs.json에 저장됨(job-store.mjs). 재시작 때 진행 중이던 작업은 "중단됨" 실패로 복원되고 다시 시도 가능.
- 작업 카드 버튼 전부 동작: 재생(보관함에서 열기), 폴더 열기(서버가 탐색기 실행), YouTube 업로드(업로드 안 된 곡만 재업로드), 자세히(곡별 업로드 상태/링크), 목록에서 지우기, 취소, 다시 시도. 카드에 트랙 배지 표시.
- 문서화 완료: README.md(설치/포트/명령/YouTube/구조), AGENTS.md(명령+구조), .env.example(스코프 설명 수정), knowledge 3종 갱신.
- 테스트 205개 통과. typecheck / build 정상. 브라우저에서 Codex CLI 표시·명령 감지·설정 저장도 확인.
- 다음 후보: `.env`의 YOUTUBE 값을 README에 예시로만 남기고 실제 값은 커밋 제외 확인(`.gitignore`에 `.env` 포함됨), 트랙별 실제 업로드 1건씩 재확인.
