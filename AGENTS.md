# MusicAutomation Project Instructions

## Product

- Build a Korean-language application that automates SongYUE2 music generation, optional refinement/post-processing, file output, and YouTube uploads.
- Use `C:\Claude\AI-MusicProbe` as the primary visual/design reference.
- Use `C:\Claude\SongYUE2\README.md` as the source of truth for SongYUE2 API integration.
- Use `G:\Claude\MeetingNote` as the source of truth for LLM provider configuration patterns.

## Coding Rules

- Write all source-code comments in English.
- Write all user-facing UI text in Korean.
- Keep input dialogs and forms safe for small screens, large fonts, and on-screen keyboards.
- Preserve and verify existing UI flows when fixing UI issues.
- Never commit secrets. Copy only required environment variable names into `.env.example`; use local `.env` values only when explicitly needed for local execution.

## Commands

- `start.bat` — kill anything already on 4312/5181, then `npm run dev`. SongYUE2 on 4311 is reused, never killed.
- `stop.bat` — kill 4312/5181 plus this app's processes only.
- `npm run dev` — API (`node --watch`) + Vite on `127.0.0.1:5181`.
- `npm run typecheck` — types only.
- `npm test` — `npm run check` (node --check on every server file) plus the full test suite.
- Run `npm run typecheck` and `npm test` before committing.

`.env` is read once at server startup. Changing it requires a restart.

## Architecture

- API on 4312, UI on 5181, SongYUE2 on 4311. Ports are allocated in `C:\Claude\PORTS.md`.
- Tracks are `ko` / `en` / `ja` / `zh` / `inst`. Each track maps to at most one YouTube channel via `settings.youtube.accounts[].role` (`accountForRole()`), never round-robin.
- Secrets live in `data/runtime/secrets.json`, non-sensitive settings in `settings.json`. Both are gitignored.
- Songs are `YYMMDD-{serial}.{ext}` with `-lyric.txt` and `-style.txt` beside them; titles live in `output/.songs.json`.
- A new track means editing `ACCOUNT_ROLES` (settings.mjs) and `SONG_LANGUAGES` (auto-song.mjs, src/types.ts) together.
- The random mode is prepare-then-generate in one click: `runSubmit()` takes an explicit `SongForm` snapshot because React state setters have not flushed yet when the prepared result is submitted.
- YouTube OAuth requests exactly `youtube.upload` + `youtube.readonly`. See `memory-bank/knowledge/trouble-shooting.md` before touching scopes.

## Memory Bank

- Keep `memory-bank/active-context.md` concise and current.
- Append transient findings to `memory-bank/CACHE.md` during a wave.
- Flush reusable findings to the appropriate file under `memory-bank/knowledge/` when a wave completes.
