# Working Cache

## Active Findings

(비어 있음)
## Different songs per batch, 5 styles, Krea2 for SongYUE2, Codex (2026-10-02)
- "만들 곡 수" N = N different songs: song 1 is the form's text, songs 2..N are written fresh (lyrics + 5 style candidates, one drawn at random). Every job has count 1. A random-picked topic (`randomDirection`) is re-picked per extra song; a typed one is reused. Live check with the real LLM: 3 songs, 3 distinct titles/lyrics/styles, ~3.5 min of LLM time per extra song, so a big batch makes the queue request long.
- Style candidates: STYLE_COUNT = 5 (genre/tempo/instruments must differ), normalizeStyles requires exactly 5, instrumental drops only the candidates that name vocals.
- Test fixture trap: a scripted LLM that hands out texts in order repeats song 1's title in queue-only tests; use `startAt: 1` there.
- SongYUE2 cover model moved from Z-Image Turbo to Krea 2 Turbo (C:\Claude\SongYUE2\backend\cover-art.mjs). Verified by running the module: picked krea2_turbo_nvfp4 + qwen3vl_4b_fp8_scaled + qwen_image_vae, CLIP type krea2. A running SongYUE2 server keeps the old module until it is restarted (ESM is cached; the server was started before the edit).
- Codex CLI provider (`codex exec --ephemeral --sandbox read-only --skip-git-repo-check --color never -`, stdin prompt, cwd = os.tmpdir()). Invocation verified; an account usage limit makes it fail, and the chain then falls through to the next provider.
- A bash `node -e "..."` with a template literal inside double quotes lets the shell expand `${...}` and backticks and silently corrupts the file; write the script to a file or use the Edit tool.

## Style prompts, SongYUE2 engines, top bar, footer player (2026-10-02..05)
- Vocal quality follows the VOICE description, not the genre. Prompts the user likes use "warm, expressive / raw, soulful, intimate" voices, a sparse real-instrument arrangement, a BPM, a deep reflective mood; they even contain "breathy", "whispered", "close-mic'd". Banning words (airy/breathy/vinyl...) was wrong and the model ignores bans anyway.
- The direction pool was the root cause of light, AI-sounding songs: phrases like "투명하고 가벼운", "소년 같은 맑은", "밝고 경쾌한" are copied straight into the style. Swapped 6 vocal + 4 mood phrases for soulful/deep ones.
- Style length is not limited (target 550, guard 1200; SongYUE2 accepts 4000). Do not re-introduce length ranges (I once added 150-320 for instrumental and the user caught it).
- Instrumental style: the user's tag line "Jazz ballad, slow unhurried tempo, cinematic warmth and intimate close recording, warm piano sound, upright bass, soft brushed drums, gentle acoustic guitar" is the reference. The LLM still writes long prose, but the two songs the user listened to were "good" - leave the prompt as is unless a new complaint comes.
- SongYUE2 engines (verified live): no LoRA -> audio.cpp with yue2-3b-q8_0.gguf (code only); LoRA (all instrumental songs) -> yue-server.exe with YuE2-3B-Q8_0.gguf + YuE2-Vae-F32.gguf + yue-adapters (seen in the process list). The external API ignores the model picked in SongYUE2's UI: modelId defaults to q8.
- SongYUE2 sometimes drops the connection mid-run ("SongYUE2 서버에 연결할 수 없습니다"), failing one job; retry works. GPU sits at 100% / VRAM ~90% while rendering, ~77% VRAM idle (models stay loaded).
- Top bar: /api/system/stats proxies SongYUE2 /api/system/stats + /api/generate/status (music) + ComfyUI /queue (image). /api/health returns the provider that really answered last (llmLastUsed).
- Footer player lives in App (one <audio>), the library list is its queue; card picture plays, card body opens the dialog; dialog button drives the footer.
- YouTube: a channel's daily upload limit (uploadLimitExceeded, ~9-10 per rolling 24h seen on the ko channel) is separate from the API quota (see earlier notes).
- Shell trap again: bash `node -e "..."` with `${}`/backticks corrupts files; write a .cjs with the Write tool.
