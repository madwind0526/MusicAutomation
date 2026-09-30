# Active Context

- 남아 있던 3개 항목(폴더 선택 버튼, 사이드카 누락 로그, 큐 취소/재시도) 모두 구현 완료 및 브라우저/curl로 실제 동작 확인 (2026-09-30).
- 폴더 선택: `/api/browse` + `FolderPickerModal`로 서버사이드 탐색기 구현 (MeetingNote 프로젝트의 FileNavigator 패턴을 Electron 없이 이식). CreatePage/SettingsPage 양쪽에 연결됨.
- 취소/재시도: `job-manager.retry()` 신규 추가, `POST /api/jobs/:id/cancel`·`/retry` 라우트 연결, JobList의 장식용 버튼들을 실제 동작으로 교체.
- 사이드카 저장 실패 시 `console.error` 로그 추가 (job-manager.mjs) — 이전엔 실패해도 흔적이 안 남았음.
- 테스트 92→103개로 증가, 전부 통과. typecheck/build 모두 클린.
- 다음 세션 시작 시: JobList의 재생/폴더 열기/업로드/더보기 버튼은 여전히 장식용(onClick 없음) — 필요 시 다음 작업으로.
