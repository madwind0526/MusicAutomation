# Active Context

- 트랙 4종(한국어/영어/일본어/악기만) 구조로 변경 (2026-09-30). "악기만"(inst)은 언어 체크박스 목록에 있지만 실제로는 멜로디 없는 연주곡 트랙이며, 원래 방향으로 연주곡 파이프라인(generateLyricsAndStyles mode=instrumental)을 따로 돌려 만든다.
- YouTube 채널은 트랙마다 전용 1개: 설정의 계정에 role(ko/en/ja/inst)이 있고 업로드는 job.meta.language → accountForRole()로 고정 매핑. 예전 selected/라운드로빈은 제거됨.
- 체크 안 한 트랙은 생성·업로드 안 함. 채널이 연결 안 된 트랙은 곡만 만들고 업로드 안 함. 곡 수 N이면 체크한 트랙마다 N곡(4개 체크 + 10곡 = 40곡).
- 기존 채널(EndlessWhisper)은 역할이 없어서 첫 계정을 한국어로 자동 이어받는 마이그레이션이 normalizeSettings에 있음. 영어/일본어/악기만 채널은 사용자가 나중에 설정 화면에서 연결.
- 4개 채널은 .env의 YOUTUBE_CLIENT_ID/SECRET을 공유 (채널별 refresh token은 secrets.json에 따로). 주의: API 할당량은 프로젝트 공유라 기본 하루 약 6곡 업로드 한도 - 증액 신청 필요.
- 테스트 111개 통과. JobList의 재생/폴더 열기/업로드/더보기 버튼은 여전히 장식용.
