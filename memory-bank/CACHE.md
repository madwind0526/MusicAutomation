# Working Cache

## Active Findings


## Library card YouTube upload (2026-10-01)
- Card top-left button uploads one library mp4 to the channel of its track (`detectTrack` reads ko/en/ja/inst back from the lyric) via `POST /api/library/:id/upload`, then runs the same after-upload move (mp4 + lyric + style + title to the move folder).
- `data/runtime/uploads.json` (upload registry, key = file stem) records every successful upload, job-made or manual. The library shows a green "업로드됨" link instead of the button and refuses a second upload (409 ALREADY_UPLOADED). Gitignored with the rest of data/runtime.
- Record the upload BEFORE moving files: the video is public whatever happens locally.
- Server-side in-flight guard per song id; the client also disables every upload/refresh button while one runs.
- Live check done without uploading (buttons render with the right channel names); a real upload was not triggered because it publishes publicly.
