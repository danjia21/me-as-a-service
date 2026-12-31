# <sub><img src="public/favicon.svg" width="32" height="32" alt="" /></sub> Me-as-a-Service

**Turn your portfolio into a conversation.** Give visitors a meeting link where they can ask your AI representative about your work, interrupt a spoken answer, or follow up by text. You supply the facts in Markdown and choose how your representative looks.

[![Watch the Me-as-a-Service voice demo](docs/demo.webp)](docs/demo.mp4?raw=true)

[Watch the 30-second demo (MP4, 1.1 MB)](docs/demo.mp4?raw=true)

- **Voice or text.** Live transcripts appear alongside the animated avatar. Choose **Chat by text** to skip the microphone, camera and audio playback.
- **Your own profile.** Start with a fictional accessibility engineer and a Three.js robot. Swap in your own notes, portrait or custom renderer without editing the meeting UI.
- **Self-hosted.** Run the app on Node.js or [deploy on Render](#deployment-and-limits). The server calls OpenAI and tracks estimated spending in SQLite.

## Quick start

Use Node.js 24 and pnpm 11. Run these commands from a fresh checkout.

```sh
pnpm install --frozen-lockfile
cp .env.example .env
```

Set `OPENAI_API_KEY` in `.env`. Chat requires access to `gpt-6-luna`. For [hosted voice](#deployment-and-limits), you also need `gpt-live-transcribe` and `gpt-realtime-2.1-mini`. Set `HOSTED_VOICE=false` to skip hosted speech. **Live calls are billable**, including the initial generation of hosted greeting audio. To try the [offline checks](#development-and-offline-checks), skip the key and server.

```sh
pnpm dev
```

Open [localhost:3000](http://localhost:3000) in desktop Chrome. Ask Alex Morgan’s representative “What did you build for Waylight?” and follow up with “Who uses it?” You can also try the same conversation in the terminal.

```sh
pnpm ask "What did you build for Waylight?" "Who uses it?"
```

Stop the development server before running a production build on the same port.

## Build your knowledge base with Codex

The included [`$initialize-knowledge-base` skill](.agents/skills/initialize-knowledge-base/SKILL.md) turns a résumé, project sources and your answers into Markdown your representative can use. It can also refresh a single project when your work changes.

Open this repository in Codex, attach a redacted résumé and point Codex to a project you want to discuss. Try this prompt with a new profile directory.

> Use $initialize-knowledge-base to create my profile in ../profile from my résumé and the project I shared. Ask me what I personally built and what the team contributed. Add follow-up questions I can use to test the answers. Show me the notes before I publish them.

Keep personal material outside the app checkout. Review every claim and remove anything visitors shouldn't learn. Then [run your profile](#bring-your-own-profile) with `PROFILE_DIR=../profile`. The fictional example works without Codex.

## Bring your own profile

If you already created a profile with Codex, skip the copy command. Otherwise, copy [examples/alex](examples/alex) **outside this checkout** into a new directory. Keep the same `PROFILE_DIR` for the build and the server. Paths are relative to the application root.

```sh
cp -R examples/alex ../profile
export PROFILE_DIR=../profile
pnpm build
pnpm start
```

Edit `profile.yaml` for the name, role, greeting, HTTPS links and optional pronunciation rules. The GitHub link always opens the application repository. Only use information suitable for visitors here. The server reads `instructions.md` and every Markdown file under `knowledge/` in sorted order at startup. The combined limit is 160,000 bytes. Restart after editing notes. Rebuild when changing avatar assets, code or mode.

For scripted verification, add a `conversation.json` array of questions like [Alex’s](examples/alex/conversation.json). The meeting itself does not need this file.

Keep raw sources, unredacted documents and secrets outside the profile. Treat every fact in the model context as public. Only the built frontend is served as static files in production. Keep development servers private.

### Avatar choices

The default Three.js robot blinks, listens, glances up while thinking and moves its mouth with speech. A matching portrait appears in the lobby and when WebGL is unavailable. Reduced motion keeps the robot still. For a photo, place `portrait.webp` in the profile root and use `avatar: { type: portrait, portrait: portrait.webp }`. PNG and JPEG also work.

To animate your own character, use this section in `profile.yaml`.

```yaml
avatar:
  type: custom
  entry: avatar/index.js
  portrait: portrait.webp
```

Export an async `createAvatar(canvas)` function returning an object with a synchronous `render(frame)` method. See the [default renderer](src/avatars/default.ts) and [frame fields](src/meeting/avatar.worker.ts). The worker supplies an OffscreenCanvas, elapsed milliseconds, square pixel size, reduced motion flag, meeting state, greeting, turn number and mouth movement. The app handles scheduling, worker termination and portrait fallback. JavaScript and TypeScript entry points are supported. Three.js is available to custom renderers.

**Only use trusted renderer code.** Vite bundles the selected renderer, its imports and portrait for visitors. Keep imports inside the avatar directory and never import knowledge, profile YAML or credentials. A private Git repository does not hide browser assets.

### Deploy a private profile on Render

Keep a private parent repo with `profile/`, `render.yaml` and this application pinned as a Git submodule named `app/`. Use an HTTPS submodule URL. Clone with `git clone --recurse-submodules`. Give Render read access to the private parent and any private submodules. Create the Blueprint from the parent repository.

Copy the application's Blueprint to the parent root. Leave Render's root directory unset, prefix both commands with `cd app &&`, and set `PROFILE_DIR` to `../profile`. Use `autoDeployTrigger: commit` if the parent has no CI. Push profile changes to the parent. To upgrade the application, check out a reviewed release inside `app/` and commit the updated submodule pointer in the parent.

## Knowledge and privacy

**Assume visitors can learn anything in your notes.** Each chat request sends the full instructions, all knowledge Markdown, recent conversation and visitor question to OpenAI with storage disabled. Hosted voice also sends visitor speech for transcription and reply text for synthesis. Provider retention policies still apply. The server keeps completed turns in memory and discards sessions on expiry, leave or restart. Logs contain usage and timing, and SQLite contains daily cost totals and the fixed greeting audio. The camera preview stays local. Browser speech may send audio to the browser provider.

## Deployment and limits

Create a Render Blueprint from [render.yaml](render.yaml). Set the API key as a secret and `PUBLIC_ORIGIN` to the exact HTTPS origin visitors use, such as `https://meet.example.org`, without a trailing slash. Configure the domain in Render. Check `/health` and test a meeting from that origin. The Blueprint uses one paid instance with a persistent disk. Deployments interrupt active meetings.

Use [the environment example](.env.example) for limits. Direct connections ignore forwarded IPs. The Blueprint assumes one trusted hop and uses the rightmost forwarded address. Verify the proxy chain before launch. Only trust hops that always append or replace the address. IP limits can affect shared networks and cannot stop distributed traffic. Origin checks protect browser requests but are not authentication.

Each session allows one pending turn. Input, output, history and request times are bounded. The server reserves estimated maximum cost in integer microdollars before paid work. Only confirmed usage releases unused reservations. UTC day and month totals survive restarts on the mounted disk. Rate windows and session limits live in memory. Estimates use the prices in [agent.ts](server/agent.ts), [app.ts](server/app.ts) and [voice.ts](server/voice.ts). Review rates when changing models. The ledger cannot enforce a provider invoice limit or track other users of the key.

The Render blueprint and example environment enable hosted speech with `HOSTED_VOICE=true` and `VOICE_NAME=ash`. Hosted speech requires access to `gpt-live-transcribe` and `gpt-realtime-2.1-mini`. Forward WebSocket upgrades for `/voice/live` through the proxy. The microphone streams 24 kHz mono PCM during speech. The server reserves $0.006 per segment of up to 20 seconds. Drafts appear in chat as words arrive. Finalization starts after 960 ms of quiet. Speaking again before 1.6 seconds continues the same question in another segment. The transcription limit defaults to 30 segments per minute per joining IP (`TRANSCRIPTION_SEGMENTS_PER_MINUTE`), independent of the chat turn limit. When the limit is reached, the app discards the incomplete question and pauses transcription until a slot opens. Visitors can repeat their question when listening resumes. Other streaming failures turn off the microphone so visitors can retry or type. Replies stream as audio arrives, with browser speech as a fallback. At startup the server loads the greeting from SQLite and synthesizes missing clips in the background. Each new voice or changed phrase incurs a one-time synthesis cost against the normal budget. Only the fixed greeting is cached. No provider credential reaches visitors.

On devices with a coarse primary pointer, hosted transcription starts after both greeting clips finish. Later replies support spoken interruptions. Hosted meetings set a short-lived, HTTP-only cookie so the same browser can continue a session if its network address changes. Leaving clears the cookie. Rate limits for turns, speech synthesis and transcription stay tied to the joining IP.

Set `HOSTED_VOICE=false` to use browser speech only. To change the hosted voice, set `VOICE_NAME` to a [Realtime voice](https://developers.openai.com/api/docs/guides/realtime-conversations) and restart the server. Add pronunciation rules to the profile’s `pronunciations` mapping. Both speech engines receive “way light” while the transcript keeps “Waylight”.

## Development and offline checks

`pnpm dev` serves the React app with hot reload at [localhost:3000](http://localhost:3000) and mounts the production Fastify API. `pnpm preview` runs the production server against the latest build. Both use your configured OpenAI key and spending limits. Keep development servers private.

```sh
pnpm exec playwright install chromium
pnpm check
```

`pnpm check` checks formatting, lint and types, runs backend tests, builds the frontend and runs Chromium tests. Run with the example profile before contributing. Each browser test starts a fresh production server with an in-memory usage ledger, simulated devices and a test provider. No API key is required. See the [testing guide](tests/README.md) for the commands and where to find their code and results.

## Record a live end-to-end verification

Run `pnpm verify:conversation` for one text conversation without a build or browser. It asks every question in [conversation.json](examples/alex/conversation.json) in order and saves the greeting and all replies to `output/verification/text-conversation.json`. Each turn uses a billable OpenAI call.

For the recordings followed by the same text conversation, run `pnpm verify` after installing Chromium. This builds the app and runs temporary loopback servers with hosted voice enabled. It uses real, billable OpenAI calls and the configured usage ledger. It does not change the deployment or require access to your microphone, camera or desktop.

```sh
pnpm verify "What did you build for Waylight?"
VERIFY_WAV=/path/to/question.wav pnpm verify
```

By default macOS `say` supplies the visitor voice. On other platforms provide a short spoken question as `VERIFY_WAV` (0.2–18 seconds, one utterance). It overrides the command-line question. The recording captures the browser viewport, synthetic or supplied visitor audio, and the app's Web Audio playback.

Each run prints the conversation. Successful runs replace the files in `output/verification/` and print their absolute paths. Git ignores these local files.

- `voice-turn.webm` records a spoken question through transcription, streamed chat and spoken playback.
- `walkthrough.webm` follows a visitor through device settings, denied microphone access, typing with spoken replies, toggling chat, leaving and switching to silent chat. After a follow-up, one more question triggers the actual HTTP 429 response and a visible limit notice. The walkthrough server uses a temporary three-turn-per-minute limit across both sessions. Deployed limits stay unchanged.
- `response.txt` contains the first answer. `conversation.json` contains the actual submitted questions and streamed answers for the two recordings.

The command checks the replies against the UI and checks the recordings for audible responses. Review the files for answer quality and pronunciation. Live verification is separate from the offline CI checks.

## Contributing

Run `pnpm check` with the fictional profile before opening a pull request. Use fictional data in tests, screenshots and issues. Keep real profiles, transcripts, API keys and usage databases out of contributions. Report security issues privately to the maintainer.

## License

Me-as-a-Service is source-available under the [MIT + No Capture License (MITNC-1.1)](LICENSE). This includes the default Three.js robot, its animations and its portrait. The license permits commercial use, modification and redistribution for anyone who meets its terms. Section 2 defines which parties are excluded.

Third-party components retain their own licenses. The [waveform icon](public/favicon.svg) includes the Lucide license.
