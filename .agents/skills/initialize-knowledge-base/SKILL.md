---
name: initialize-knowledge-base
description: Bootstrap or refresh the Me-as-a-Service meeting agent’s Markdown knowledge from a résumé, project repositories, publications and personal answers. Use for missing interview answers or stale project articles.
---

# Initialize the meeting knowledge base

## Choose the profile before editing

Start from the workspace the user opened. The skill directory may be a symlink.

- In a deployment repo with `app/server/agent.ts` and `profile/`, the app root is `app/` and the default profile is `profile/` beside it.
- In a standalone app with `server/agent.ts`, the default is `examples/alex/`. Use that directory only for the fictional demo. For personal material, use a separate directory outside the app checkout, such as a new `../profile/`. Never overwrite an existing profile when starting a new one.
- An explicit `PROFILE_DIR` takes precedence in either layout. Resolve relative values from the app root. If the user names a different target, clarify any conflict before editing.

Read the app's `server/agent.ts`, the selected profile's `instructions.md` and relevant articles. For a new personal profile, follow the structure of `examples/alex/` and replace all fictional details, including the greeting, links, pronunciations and conversation questions. Every Markdown file under the selected profile's `knowledge/` becomes public-facing model context on startup. Keep raw inputs, interview drafts, secrets, private paths and contact details outside it.

## Build from evidence

- For a fresh profile, start with a contact-redacted `resume.md` from the supplied résumé. Preserve dates, degrees, team scope and qualifications. For an update, keep unrelated notes and revise stale claims at their source.
- Map likely visitor questions to evidence. Include what the person does, why a particular problem matters, what they personally built, a concrete engineering choice and an outcome. Check career preferences separately. Ask focused questions about missing personal facts when needed, and continue with supported topics.
- Use `personal/` for first-person accounts grounded in the person's own statements. Follow the neighboring question, account and evidence-boundary format. A commit or paper alone cannot establish motivation, individual ownership or job plans.
- Use `public/` for verified publication or project context. Check primary sources, retain exact public links and attribute team results.
- Use `projects/` for implementation walkthroughs. Compare the README with current code and tests, including any supplied sibling repository. Separate working features from design goals. Explain a user scenario, the mechanism and a failure case or tradeoff. Label illustrative examples and omit unsupported adoption or performance claims.

## Check the conversation

Lead each topic with a short answer a visitor can understand. Save technical detail for follow-ups. Reconcile conflicting or duplicate notes. Keep speaking rules in the selected profile’s `instructions.md` and facts in the articles.

Add representative gaps to that profile’s `conversation.json`. Check a broad question, a contextual follow-up and an unsupported premise. Review the diff for public suitability. From the app root, set `PROFILE_DIR` to the selected profile for this check only. For example, for the deployment layout run

```sh
PROFILE_DIR=../profile node --input-type=module -e 'import { instructions } from "./server/agent.ts"; console.log(Buffer.byteLength(instructions))'
```

Run `pnpm check` from the workspace root with `PROFILE_DIR` unset so the app's fixture tests use the fictional profile. The deployment repo also checks its own profile. Restart the server to reload edited notes.

The loader rejects context above 160,000 bytes. Trim duplication before adding more. Offline checks use a scripted provider. When live testing is authorized, run `pnpm ask "Question" "Follow-up"` from the app root with the selected `PROFILE_DIR` for a billable conversation that sends the full context to OpenAI. Inspect the answers for specificity, attribution and unsupported claims. Report any gaps and distinguish offline from live verification.
