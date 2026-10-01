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
