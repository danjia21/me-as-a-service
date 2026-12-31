# Testing the meeting

Run these commands from the project root using Node 24. Install Chromium once with `pnpm exec playwright install chromium`.

| Command                                                | What it runs                                                              | OpenAI usage |
| ------------------------------------------------------ | ------------------------------------------------------------------------- | ------------ |
| `pnpm check`                                           | Formatting, lint, types, backend tests, frontend build and Chromium tests | Offline      |
| `pnpm ask "What is Waylight?" "Why did you build it?"` | A terminal conversation with one turn per argument                        | Billable     |
| `pnpm verify`                                          | Voice and walkthrough recordings followed by the text conversation        | Billable     |
| `pnpm verify:conversation`                             | Only the scripted text conversation                                       | Billable     |

## Automated tests

- [server.test.ts](server.test.ts) exercises Fastify directly, covering sessions, cancellation, rate limits, budgets and voice restrictions.
- [meeting.test.ts](meeting.test.ts) drives the built app in Chromium against Fastify. It covers voice, text, device access, error recovery, cleanup and layout.

Both use simulated AI responses. Browser tests also simulate devices. Playwright saves failure traces under `output/playwright/test-results/`.

## Live verification

Set `OPENAI_API_KEY` in the repository root’s `.env` file. All live commands use the configured spending limits.

- `pnpm verify:conversation` (or `pnpm verify conversation`) runs [verify.ts](live/verify.ts) without a build, browser or audio. Edit `conversation.json` in the active profile (see [Alex’s example](../examples/alex/conversation.json)) to change the questions. The script asks them in order in one session using the same [text client](live/conversation.ts) as `pnpm ask`. Only this local session sets its turn and per-minute limits to the number of questions. The server keeps its usual rolling history. The saved `text-conversation.json` includes the model, greeting and every question and answer.
- `pnpm verify` runs the recordings first, then the text conversation. A custom voice prompt or WAV affects only the recording.
- [walkthrough.ts](live/walkthrough.ts) uses [recording.ts](live/recording.ts) to record Chromium. The walkthrough includes denied microphone access, typed fallback, chat, silent chat and a real rate-limit response on a temporary server.

The latest successful run lives in `output/verification/`. Open `voice-turn.webm` or `walkthrough.webm`. The same folder holds the input audio (`visitor.wav`), first answer (`response.txt`) and the recorded turns (`conversation.json`). Copy any files you want to keep before running verification again.

See the [live recording instructions](../README.md#record-a-live-end-to-end-verification) for custom questions and WAV input.
