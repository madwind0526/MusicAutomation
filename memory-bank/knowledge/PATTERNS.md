# Patterns

## LLM 제공자 fallback 체인
`server/services/llm.mjs` — 설정에서 고른 제공자를 체인 맨 앞에 놓고, 나머지는 Claude CLI → OpenCode CLI → Ollama 순으로 시도한다. 각 제공자는 endpoint/model이 비어 있으면 체인에서 자동 제외되고, 이미 체인에 있는 제공자는 중복 추가하지 않는다. 실패 시 전환 사유를 콜백으로 알리고, 전부 실패하면 각 제공자의 실패 사유를 모아 함께 보고한다.

## 모델 지시문은 영어, 결과물은 한국어
가사/스타일/번역 프롬프트 전부 "모델에 보내는 지시는 영어로만, 생성되는 가사는 한국어로" 원칙을 지킨다 (`server/services/llm.mjs` 테스트에 명시). 새 LLM 기능을 추가할 때도 이 분리를 유지할 것.

## 파일명 기반 곡 저장 (사이드카 패턴)
`server/songyue/sidecar.mjs`, `server/songyue/output-path.mjs` — 곡은 `{YYMMDD}-{serial}.{ext}`로 저장하고 같은 이름으로 `-lyric.txt`, `-style.txt`를 나란히 둔다. 제목은 사이드카가 아니라 별도 색인 파일(`output/.songs.json`)에 모아서, 사이드카가 없어도 색인만으로 제목 표시가 가능하게 한다.

## 커스텀 오디오 플레이어 (Edge 네이티브 컨트롤 이슈)
`src/pages/LibraryPage.tsx`의 `AudioBar` — `<audio controls>`의 Edge 네이티브 컨트롤 바가 다크 테마 다이얼로그 안에서 밝은 시스템 배경으로 렌더링되어 흰색 판처럼 보이는 문제가 있어, 재생/탐색 바를 직접 구현함. 다크 테마 UI에서 오디오 재생 UI가 필요하면 네이티브 컨트롤 대신 커스텀 바를 우선 고려.

## Electron 없는 프로젝트의 폴더 선택 (서버사이드 탐색기)
브라우저는 보안상 JS로 OS 절대경로를 얻을 수 없고(`showDirectoryPicker()`도 핸들만 줌), Electron 없이는 네이티브 다이얼로그도 못 쓴다. 해결책은 로컬에서 도는 서버가 대신 `fs.readdir`로 디렉토리를 읽어 절대경로를 돌려주는 것 — `server/services/browse.mjs`의 `listDirectory()` + `/api/browse` GET 라우트, 프론트는 `src/lib/filePicker.ts`(요청/resolve 페어를 등록하는 host 패턴) + `FolderPickerModal`/`FolderPickerHost`. `C:\Claude\MeetingNote`의 `FileNavigatorModal`/`filePicker.ts`가 원형(그 프로젝트는 Electron IPC 경로도 겸하지만, 웹 전용 fetch 경로만 떼어내 재사용 가능). 다른 Electron 없는 프로젝트에서 폴더/파일 선택이 필요하면 이 패턴부터 재사용할 것.

## 작업 재시도는 새 작업으로, 기존 작업을 되살리지 않는다
`job-manager.retry(id)`는 끝난 작업(`completed`/`failed`/`cancelled`)의 `request`를 그대로 `enqueue()`에 다시 넣어 새 job을 만든다. 기존 작업 객체를 상태만 되돌려 재사용하면 이미 `completedAt`이 찍혔고 드레인 루프의 정리 대상이 될 수 있어 경합이 생긴다 - 새 job으로 만드는 편이 안전하고, `normalizeGenerationRequest`가 자기 출력(`style`, `styleIndex: null` 등)을 다시 입력으로 받아도 그대로 통과하도록 멱등하게 짜여 있어 가능하다.

## Job manager 순차 처리
`server/songyue/job-manager.mjs` — 여러 곡을 병렬이 아니라 순차로 생성하고, SongYUE busy 응답은 재시도한다. YouTube 업로드도 마찬가지로 한 곡씩 순차 업로드(업로드 실패는 해당 곡에만 기록, 배치 전체를 막지 않음).

## 랜덤 방향은 로컬 문구 파일에서 조합
"랜덤하게 만들기"에서 방향이 비어 있으면 LLM에게 주제를 짓게 하지 않고 `data/direction-pool.json`의 세 칸(content 20 / vocal 15 / mood 15)에서 하나씩 뽑아 "내용. 가수, 분위기."로 조합한다 (`server/services/direction-pool.mjs`). 보컬 곡 4,500가지, 연주곡은 가수 칸을 빼고 300가지. 사용자가 JSON을 직접 고쳐 문구를 늘리는 구조라 칸마다 문구 1개 이상만 유지되면 된다.

## 곡마다 다른 앨범 사진 (표지 → 영상 합성)
SongYUE2의 자동 표지는 프롬프트에 "음악 스타일 단어와 가수 성별"만 넣어서 늘 비슷한 그림(듀엣이 악기 든 장면)이 나온다. 그래서 mp4는 SongYUE2에 wav로만 만들게 하고(`job-manager`의 `composeVideo` 훅) MusicAutomation이 표지를 만들어 ffmpeg로 합성한다(`server/services/cover-art.mjs`, `song-video.mjs`, `video-compose.mjs`). 표지는 LLM이 가사에서 뽑은 영어 검색어/장면으로 정한다(`planCover`). 순서는 `COVER_SOURCES`(기본 comfy,web,graphic): ComfyUI(Krea2) → Pixabay 무료 사진 → ffmpeg 그래픽. 웹 사진을 먼저 했더니 가사와 어긋나는 사진이 섞여 Krea2를 앞으로 옮겼다. 아무 웹 이미지는 저작권 클레임 위험이라 라이선스가 명확한 Pixabay만 쓴다. ComfyUI는 모델 프로필(krea2 / flux2 / qwen / zimage, 자동은 앞에서부터 설치된 것)이고 워크플로는 ComfyUI 공식 템플릿의 노드·값을 API 형식으로 옮긴 것. 기존 곡은 `POST /api/library/:id/cover`로 사진만 교체(오디오는 그대로 복사). 
