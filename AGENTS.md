# MusicAutomation Project Instructions

## Product

- Build a Korean-language application that automates SongYUE2 music generation, optional refinement/post-processing, file output, and YouTube uploads.
- Use `C:\Claude\AI-MusicProbe` as the primary visual/design reference.
- Use `C:\Claude\SongYUE2\README.md` as the source of truth for SongYUE2 API integration.
- Use `C:\Claude\MeetingNote` as the source of truth for LLM provider configuration patterns.

## Coding Rules

- Write all source-code comments in English.
- Write all user-facing UI text in Korean.
- Keep input dialogs and forms safe for small screens, large fonts, and on-screen keyboards.
- Preserve and verify existing UI flows when fixing UI issues.
- Never commit secrets. Copy only required environment variable names into `.env.example`; use local `.env` values only when explicitly needed for local execution.

## Memory Bank

- Keep `memory-bank/active-context.md` concise and current.
- Append transient findings to `memory-bank/CACHE.md` during a wave.
- Flush reusable findings to the appropriate file under `memory-bank/knowledge/` when a wave completes.

