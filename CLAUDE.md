# CLAUDE.md — PTScribe

**PTScribe** is a note-taking + transcription app for physical therapists, modeled on Heidi-style "record the visit, get a structured note." Headline workflow: open a session → record (or upload) → transcribe → curate → generate a structured note → finalize. All clinical data stays on-device (`localStorage` + IndexedDB). A Cloudflare Worker is the AI proxy, the auth backend, and the D1 store for accounts, orgs, API keys and non-clinical config; it never stores clinical data.

## Before editing

1. **Read [CONTEXT.md](CONTEXT.md) for the shared vocabulary.** It is the glossary for the core workflow (Capture → Curate → Generate → Finalize). Use its terms in code, UI, and PRs; where code or docs use older names, CONTEXT.md wins on _vocabulary_. It describes the intended workflow, and one part is not built: dropping per-clip audio at Finalize and keeping a combined Blob for 14 days. What works today is `purgeFinalizedAudio`: at boot, if `Settings.retention.autoDeleteAudioAfterDays` is set, it deletes the clip audio of sessions finalized more than that many days ago.
2. **Read the section of [docs/invariants.md](docs/invariants.md) that covers what you are changing.** It lists the non-obvious rules that break things silently.
3. Run `npm run dev` (http://localhost:8080) and try the feature in a browser before reporting a task as complete. AI routes also need `npm run dev:worker` (port 8787).

## Quick lookup

| Question                       | Answer / Pointer                                                                                                                                                                                                                                                                             |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Where do mutations write?      | `component → slice provider mutator → AppDataProvider.updateXSlice → DataRepository.save` ([Single write path](docs/invariants.md#single-write-path))                                                                                                                                        |
| Which hook for which slice?    | [architecture.md — Provider responsibilities](docs/architecture.md#provider-responsibilities)                                                                                                                                                                                                |
| Where does audio live?         | IndexedDB via `AudioRepository`, one Blob per **clip id**. Never localStorage.                                                                                                                                                                                                               |
| What are the storage keys?     | Always suffixed with the active profile id. Use `STORAGE_KEYS` / `audioDbName()`, never a literal ([Profile-scoped storage](docs/invariants.md#profile-scoped-storage-adr-0007))                                                                                                             |
| Units?                         | Dates are ms timestamps (`number`); `Session.durationMin` is minutes; IDs are `crypto.randomUUID()` inline, never timestamps                                                                                                                                                                 |
| Adding a domain field?         | Edit the Zod schema; types are `z.infer`red. There is no migration ladder, so read [Type changes ripple](docs/invariants.md#type-changes-ripple) first                                                                                                                                       |
| Default transcription models?  | Local (automatic, every session): `Xenova/whisper-tiny.en` (`whisper-small.en` for the pass after recording with "Higher accuracy" on). Cloud ("Improve with AI"): `@cf/deepgram/nova-3` via `/api/transcribe`, **1 call per session, lifetime** ([cap](CONTEXT.md#cloud-transcription-cap)) |
| Note generation providers?     | `anthropic` (default, `claude-sonnet-4-6`), `openai`, `google` via `/api/generate`; `local` / `network` call the user's own server directly                                                                                                                                                  |
| Which key does generation use? | Signed in: personal key → org key → blocked. The shared server key and `x-ptscribe-key` gate serve demo mode only ([ADR-0009](docs/adr/0009-byok-server-held-provider-keys.md))                                                                                                              |
| Models, caching, R2 seeding    | [architecture.md — AI model catalog](docs/architecture.md#ai-model-catalog)                                                                                                                                                                                                                  |
| Demo mode?                     | `VITE_DEMO_MODE` (client) defaults to **ON**; must be `false` for a production build. `DEMO_MODE` (Worker var) is its server-side twin. Demo auto-unlocks the vault, skips setup, seeds a patient, and disables cloud transcription                                                          |
| Is sign-in required?           | Yes, outside demo mode ([ADR-0010](docs/adr/0010-mandatory-auth-gate.md))                                                                                                                                                                                                                    |
| Auth email not arriving?       | Without the `RESEND_API_KEY` secret, `worker/email.ts` logs the link instead of sending it ([ADR-0004](docs/adr/0004-passkey-primary-auth-with-magic-link-bootstrap.md))                                                                                                                     |

## Environment and commands

**Shell: PowerShell** (Windows 11). Use PowerShell syntax (`$env:VAR`, `$null`); Bash is available through the Bash tool.

Standard scripts are in `package.json`. The non-obvious ones:

```
npm run test:e2e   Playwright on its own port (8090) with demo mode forced on. Pre-push runs format:check, then this; pre-commit runs lint-staged + typecheck + vitest.
npm run eval       Scores local transcription + PII removal on fictional visits against evals/baseline.json. Run it when changing audio, Whisper or PII code ([how](docs/transcription.md#measuring-quality)).
npm run eval:pii   Compares on-device PII models on fictional text, no audio. Add a model in evals/pii.config.ts ([how](docs/transcription.md#comparing-pii-models)).
npm run typecheck  App, then Worker (typecheck:app, typecheck:worker). Stops at the first failure, so app errors hide Worker errors. Root tsconfig.json checks nothing.
npm run db:migrate Local D1 only. Never add --remote without reading invariants.md on remote migrations: 0002 drops the auth tables.
```

## Documentation

Read by section, not whole files. The set is deliberately small: fold new material into these files instead of adding one ([ADR-0005](docs/adr/0005-documentation-taxonomy.md)).

- [CONTEXT.md](CONTEXT.md) — glossary
- [docs/invariants.md](docs/invariants.md) — non-obvious rules
- [docs/architecture.md](docs/architecture.md) — layers, providers, data flow, storage, Worker, model catalog, config sync
- [docs/workflows.md](docs/workflows.md) — entities, AI prompt shape, state machines, end-to-end flows
- [docs/transcription.md](docs/transcription.md) — the T1/T2/T3/Edited tiers
- [DESIGN.md](DESIGN.md) — UI design: visual identity, tokens, layout, components, accessibility
- [PRODUCT.md](PRODUCT.md) — purpose, brand, personas
- [CODING_STANDARDS.md](CODING_STANDARDS.md) — judgement rules for reviewing a diff
- [docs/adr/](docs/adr/) — decisions, kept as history; old names there are expected
- Local only, gitignored: `docs/analysis/` (dated one-offs), `docs/superpowers/` (plans, specs), `.scratch/<feature-slug>/` (issues and PRDs; triage labels `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`)

## Git workflow

- Default branch for all feature/design/bugfix/refactor work: **`main`**.
- Only touch `cloudflare-deployment` when explicitly asked ("push to cloudflare", "deploy this", "update the cloudflare branch"). To propagate: `git checkout cloudflare-deployment && git merge main && git push`.
- GitHub Actions is disabled at the repo level, so pushing deploys nothing. The live path is `npm run deploy` from `cloudflare-deployment`, also only when asked.
- Files under `docs/superpowers/plans/` and `docs/superpowers/specs/` stay **untracked** — do not commit them.

## Hard rules

- **All clinical data is client-side.** Do not add server-side storage, telemetry, or analytics that could carry session content. The Worker never stores or logs clinical data. D1 config sync carries non-clinical config only, built in one place: `projectUserConfig`.
- **AI calls go through our Worker proxy — except self-hosted endpoints.** The browser never holds the shared provider credentials. The `local` / `network` providers call the user's own OpenAI-compatible server directly, with no Worker and `credentials: 'omit'`, because proxying PHI through our infrastructure would defeat the point ([ADR-0011](docs/adr/0011-direct-browser-calls-to-self-hosted-llm-endpoints.md)). Settings keeps its HIPAA disclaimer because cloud paths still send data off the device.
- **Single write path.** Components/hooks never touch `localStorage` or IndexedDB directly — go through a slice provider mutator, or `AudioRepository` for audio Blobs.
- **Validate only at I/O boundaries.** `AppDataSchema.safeParse()` runs on load and on import, never on in-memory state.
- **Built-ins are read-only.** Templates and exercises with `builtin: true` cannot be edited or deleted at the provider level; the UI offers Clone.
- **Encryption is enforced inside the Repository layer.** Do not add a persistence path that bypasses `DataRepository` / `AudioRepository`. Tab close evicts the in-memory key; only the passphrase or the recovery code reopens the vault. ([Vault](docs/invariants.md#vault-and-at-rest-encryption))
- **No idle-lock.** Clinicians mid-visit are never interrupted by a vault prompt. An idle relock would have to define WAL-chunk behavior while locked.
- **Recorder owns wake lock + visibility.** `useRecorder` must release both on every exit path: stop, reset, error, unmount. ([Recorder lifecycle](docs/invariants.md#recorder-lifecycle-wake-lock--visibility))
- **Console calls are DEV-only.** Wrap `console.error/warn` in `if (import.meta.env.DEV)`.
- **Cloud transcription is hard-disabled in demo mode.** Local Whisper and note generation stay on.
