# Patterns

## LLM 제공자 fallback 체인
`server/services/llm.mjs` — 설정에서 고른 제공자를 체인 맨 앞에 놓고, 나머지는 Claude CLI → Codex CLI → OpenCode CLI → Ollama 순으로 시도한다. 각 제공자는 endpoint/model이 비어 있으면 체인에서 자동 제외되고, 이미 체인에 있는 제공자는 중복 추가하지 않는다. 실패 시 전환 사유를 콜백으로 알리고, 전부 실패하면 각 제공자의 실패 사유를 모아 함께 보고한다. Codex는 `codex exec`에 프롬프트를 stdin으로 넘기며, OS 임시 폴더에서 `--sandbox read-only --ephemeral --skip-git-repo-check`로 실행해 작사 요청이 프로젝트 파일이나 세션을 변경하지 않게 한다(`server/services/llm-cli.mjs`).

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

## 곡 번호는 날짜별로 1부터, 절대 겹치지 않게
파일 이름은 YYMMDD-{번호}이고 번호는 날짜마다 1부터 다시 시작한다(`nextSerialFromNames(names, dateStamp)`). 번호 계산에는 영상뿐 아니라 가사·스타일 txt와 보관 폴더(`youtube.moveFolder`)의 파일도 센다. 영상만 세면 업로드 후 G:로 이동한 곡의 번호가 비어 보여 다음 곡이 같은 번호를 받고 txt가 서로 덮어써진다(실제로 4곡이 모두 17번이 된 적 있음). 그날의 최고 번호는 `data/runtime/serial.json`({date,last})에도 기억한다.

## 곡 세트는 앨범 그림 하나를 공유
한 배치의 한국어/영어/일본어/연주곡은 같은 그림을 쓴다(`meta.cover` 객체를 모든 job이 같은 참조로 공유, 회차별로 한 장). 장면은 영어 가사로 정한다 - 한국어 곡이 먼저 큐에 들어가므로 영어 번역이 생기는 대로 같은 객체에 채운다. 로직은 `createVideoComposer`(song-video.mjs). 간판이 따라오는 소재(편의점, 가게, 간판, 포스터)는 이미지 모델이 한글/일본어 비슷한 글자를 그리므로 장면에서 걸러낸다(`stripTextProneSubjects`). Krea2는 cfg 1이라 부정 프롬프트가 없어서 "영어로만 쓰라"는 지시만으로는 막히지 않았다.

## Shorts용 영상은 최종 프레임도 정사각형으로 합성
앨범 원본의 크기가 정사각형이어도 16:9로 mp4를 합성하면 YouTube가 Shorts로 분류하지 않는다. 길이(3분 이하)뿐 아니라 최종 영상 화면비도 정사각형 또는 세로여야 한다. 현재 ffmpeg 출력은 1024×1024이며, 표지 전체를 중앙에 두고 흐림 배경을 채운다.

## 음악 보관함 카드 표지는 컨테이너 폭에 맞춰 정사각형으로
`.song-card-cover`는 고정 높이보다 `width: 100%`와 `aspect-ratio: 1`을 사용한다. 카드 열 개수가 달라지는 작은 화면에서도 표지 영역이 정사각형을 유지한다.

## 연주곡 스타일에는 보컬이라는 단어를 아예 쓰지 않는다
"Vocals are absent", "no singing" 같은 부정 표현도 SongYUE2가 보컬을 만들어 낸다(단어 자체에 반응). 연주곡은 3절(Style / Tempo / Mood) 전용 프롬프트를 쓰고 vocal/voice/singer/singing/choir/humming/male/female/duet 등이 나오면 거절하고 다시 만든다. 방향 문구에 가수 표현이 있어도 무시하게 한다.

## 준비와 생성을 한 번에: 폼 스냅샷을 넘긴다
`src/pages/CreatePage.tsx` — 랜덤 모드는 주제 조합 → 가사·스타일 준비 → 생성·업로드까지 한 번에 처리한다. 준비 직후 `setLyrics(...)` 등을 호출해도 React는 아직 state를 갱신하지 않았으므로 곧바로 `submit()`을 부르면 **이전 값(빈 값)** 이 전송된다. 그래서 `SongForm` 스냅샷을 만들어 `runSubmit(form)`에 직접 넘기고, `setXxx`는 화면에 남겨 보여 줄 때만 쓴다. 수동 제출은 `runSubmit(currentForm())`. 이 문제는 "state에 먼저 넣고 제출"하는 방식으로는 우아하게 해결되지 않으므로, 서버 왕복이 발생하는 클릭 흐름은 항상 명시적 스냅샷을 받는 형태로 작성한다.

## OAuth 토큰은 Google에서 고른 채널에 묶인다
브랜드 계체를 다루려면 `channels.list`의 `mine=true`로 채널을 열거하려는 시도가误区다. 이 파라미터는 인증 신원의 기본 채널 하나만 주며 브랜드 계체는 포함하지 않는다(공식에 `brandAccount` 옵션이 없다). 채널별 토큰을 얻으려면 Google 계정 선택 화면에서 그 채널로 전환한 뒤 승인해야 하고, 앱은 채널마다 "계정 추가"를 한 번씩 받아 저장하면 된다. 같은 방식으로 여러 채널을 다룰 앱이라면 OAuth 흐름을 설계할 때 이 전제를 먼저 확인할 것.

## 하단 플레이어는 앱 단위로 하나
`src/components/PlayerBar.tsx` — `<audio>`를 App에 하나만 두고(`audioRef`), 보관함은 `onPlaySong(song, queue)`로 요청만 한다. 큐는 보관함에서 보이는(필터된) 목록이다. 같은 곡을 다시 누르면 재생/일시정지, 다른 곡이면 `token`을 올려 자동 재생한다. 이벤트는 effect의 addEventListener가 아니라 `<audio>`의 props로 단다(로컬 서버는 너무 빨라서 effect 전에 메타데이터가 로드될 수 있다). 팝업은 자체 플레이어 없이 이 플레이어를 제어하는 버튼만 둔다(두 소리가 겹치지 않게).

## 자원 모니터는 SongYUE2를 중계한다
`GET /api/system/stats` — SongYUE2의 `/api/system/stats`(GPU nvidia-smi, CPU, RAM)와 `/api/generate/status`(음악 생성 중), ComfyUI의 `/queue`(이미지 생성 중)를 `Promise.allSettled`로 합친다. 하나가 응답하지 않아도 나머지는 보여 준다. 브라우저는 탭이 보일 때만 2초마다 읽는다. `/api/health`의 `llmProvider`는 체인이 마지막으로 성공한 제공자(`onUsed`)다.

## 트랙 목록은 한 곳에서 정의하고 순서를 고정한다
`SONG_LANGUAGES`(server/services/auto-song.mjs, src/types.ts), `ACCOUNT_ROLES`(settings.mjs), `TRACK_LABELS`, 번역 언어(`TRANSLATION_LANGUAGES`), `detectTrack`(가사로 트랙 판별: 가나→ja, 한글→ko, 한자만→zh, 그 외 en)을 함께 고친다. 트랙을 추가할 때는 기본 선택 여부(지금은 5개 모두 선택)와 채널 칸, 보관함 필터를 같이 본다.

## 곡마다 새로 쓰기
`queueSong`은 첫 곡을 폼 그대로 쓰고 둘째 곡부터 `generateLyricsAndStyles`로 새로 쓴다(스타일은 5후보 중 랜덤 1개). 랜덤으로 고른 주제(`randomDirection`)는 곡마다 `pickDirection`으로 새로 뽑는다. 한 곡이 실패해도 이미 큐에 넣은 곡은 남고 `skipped`에 곡 번호가 담긴다. 테스트용 가짜 LLM은 준비 단계를 거치지 않으면 `startAt: 1`로 첫 응답을 건너뛴다.

## 앨범 화풍은 시드에서 결정한다
`pickArtStyle(seed)`(server/services/art-style.mjs)는 `data/art-styles.json`의 화풍을 `seed % 개수`로 고른다. 그림은 `coverSeed(group, sequence)`로 곡 묶음마다 한 번 만들어 트랙들이 공유하므로, 별도 저장 없이도 한 곡의 트랙은 같은 화풍이고 곡마다 달라진다. 라이브러리의 "앨범 사진 새로 만들기"는 `Date.now()` 시드라 화풍도 새로 뽑힌다. 화풍 문구에 글자를 부르는 소재(poster, sign, text, typography ...)를 넣지 않는다(테스트가 막는다): 이미지 모델이 글자를 깨진 모양으로 그린다.
