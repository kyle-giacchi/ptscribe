# Architecture

## Layering

```
src/
  pages/        Route-level components; consume hooks and contexts only
  components/   By area: sessions/, patients/, new-session/, notes/, settings/, vault/, audio/, ...
                design/ and ui/ hold the shared primitives; common/ holds app chrome and route guards
  hooks/        useSessionMachine and its phase hooks, useRecorder, useBackgroundTranscription, ...
                sessionMachine/ holds the reducer and its types
  contexts/     AppDataProvider (root) + one slice provider per domain
  services/     DataRepository (localStorage), AudioRepository (IndexedDB), BackupService,
                configSync, mergeAppData, ai/, capture/, note/, transcript/
  lib/          Helpers without app state: audio/, vault/, profile/, pii/, clinical/, storageKeys.ts, ...
  schemas/      Zod schemas and defaultAppData; the types in types/ are inferred from them
  utils/        migrations.ts, download.ts
worker/         Cloudflare Worker: AI proxy, auth, orgs, keys, config sync
```

Dependencies flow one way: `pages/components` -> `hooks` -> `contexts` -> `services`. Nothing in `services/` imports from `contexts/` or higher.

## Shell and navigation

`AppShell` is thin: notices, `GlobalTopNav` (hidden in demo mode), the routed `<Outlet/>` and `<Toaster/>`. Page titles and per-page chrome belong to the page.

- **`GlobalTopNav`** (52 px): Today, Record, Review queue, Patients, Templates, Settings, plus Organization for org members; then `PatientQuickSearch`, `AlertsButton` and `ProfileButton`. Below 1024 px the links move into a hamburger menu.
- **`SessionTopBar`** (56 px): back-to-chart link, breadcrumb, `AddClipButton`, Audio clips toggle, Sign & export / Unlock.
- **Session content:** two tabs, `record` and `review`. Clips live in `ClipsDrawer`: a right drawer from 768 px up, a bottom sheet below.

Menus close on Escape and outside click through `useDismissable`; width-dependent layouts use `useBelowBreakpoint(maxWidthPx)`. Breakpoints are in [DESIGN.md — Responsive defaults](../DESIGN.md#responsive-defaults).

## Data flow

```
User action (click / form submit)
  -> component calls slice mutator (e.g. addPatient(p))
    -> PatientsProvider calls updatePatientsSlice(next)
      -> AppDataProvider merges slice into AppData, stamps lastModified
        -> scheduleSave fires after 300 ms debounce
          -> DataRepository.save(appData)
            -> safeLocalStorage.setItem(STORAGE_KEYS.appData, json)
```

The debounce collapses rapid successive mutations (e.g. typing in a form field) into a single write. A waiting save is flushed when the tab is hidden or closed (and the browser prompts while a save is unfinished). On unmount it is dropped, not flushed, because unmount can follow a vault lock or profile switch. Nothing is saved while an initialized vault is locked.

When another tab writes AppData, a tab with no unsaved changes takes the stored copy. A tab with unsaved changes runs a three-way merge (`src/services/mergeAppData.ts`) by `id` and field, then saves the result.

Audio Blobs follow a parallel path through `AudioRepository` to IndexedDB, keyed by clip id. `AppData` holds only the clip records.

## Boot sequence

The provider order, and why it matters, is in [invariants.md — Provider nesting order](invariants.md#provider-nesting-order).

1. `AuthProvider` resolves the BetterAuth session. Public routes render outside the app provider tree; the rest need sign-in (`RequireAuth`), or in demo mode the 6-digit code (`AppGate`).
2. `ProfileResolver` picks the active profile, which decides every storage key and the audio database name.
3. `VaultGate` asks for the passphrase if a vault exists and is locked.
4. `AppDataProvider` awaits `dataRepository.load()`: read, decrypt, `migrate()`, `AppDataSchema.safeParse`. Missing data gives `defaultAppData()`. Unreadable data is copied to a quarantine key first, and if that copy fails, saving stays blocked so the original is never overwritten.
5. `FirstRunGuard` sends a clinician without a name to `/setup` (outside demo mode).

Startup also requests durable storage (`navigator.storage.persist()`) for every user.

## Units and coordinate systems

| Domain                 | Unit                      | Notes                                                                                           |
| ---------------------- | ------------------------- | ----------------------------------------------------------------------------------------------- |
| Dates                  | **ms timestamp (number)** | `Patient.dob`, `Session.date`, `Note.finalizedAt`, `createdAt`/`updatedAt` are `Date.now()` ms. |
| Durations              | **minutes (number)**      | `Session.durationMin`. Recorder elapsed UI converts ms → mm:ss for display only.                |
| IDs                    | **UUID v4 string**        | `crypto.randomUUID()` inline. Never timestamps.                                                 |
| Audio                  | **Blob in IndexedDB**     | Keyed by clip id.                                                                               |
| Transcript / note body | **string (Markdown)**     | Note sections are plain text; export uses Markdown for downloads.                               |

## Provider responsibilities

Clinical and config slices. Every mutator ends in the matching `updateXSlice` on `AppDataProvider`:

| Provider               | Hook                | Mutators and selectors                                                                                                                      |
| ---------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `AppDataProvider`      | `useAppData()`      | `updateXSlice` per slice, `bulkUpdate`, `resetAll`. Updaters take a value or `(prev) => next`; returning the same reference skips the save. |
| `ClinicianProvider`    | `useClinician()`    | `setClinician(patch)`                                                                                                                       |
| `PatientsProvider`     | `usePatients()`     | add / update / remove                                                                                                                       |
| `SessionsProvider`     | `useSessions()`     | add / update / remove, `setStatus`, `getSession`, `forPatient`                                                                              |
| `NotesProvider`        | `useNotes()`        | add / update / remove, `finalizeNote`, `unfinalizeNote`, `getNote`, `forPatient`, `forSession`                                              |
| `TemplatesProvider`    | `useTemplates()`    | add / update / remove (update and remove are no-ops for built-ins), `cloneTemplate`, `getTemplate`                                          |
| `ExercisesProvider`    | `useExercises()`    | add / update / remove (update and remove are no-ops for built-ins)                                                                          |
| `PlansProvider`        | `usePlans()`        | add / update / remove, `activePlanForPatient`                                                                                               |
| `MeasurementsProvider` | `useMeasurements()` | add / update / remove, `forPatient`                                                                                                         |
| `SettingsProvider`     | `useSettings()`     | `updateSettings` plus one updater per settings group. `getPageMode` / `setPageMode` write straight to `localStorage`, not `AppData`.        |

Not backed by `AppData`:

- **`AuthProvider`** (`useAuth()`) wraps BetterAuth: passkey and magic link, served by the Worker at `/api/auth`.
- **`NotificationsProvider`** holds in-app alerts.
- **`ConfigSyncProvider`** has no mutators. See [Cross-device config sync](#cross-device-config-sync-d1).
- **`OrgConfigProvider`** (`useOrgConfig()`) exposes the org policy and shared library, read-only, for users with an `orgId`.

## Session flow hooks

`Session.tsx` drives the visit through one orchestrator hook, `useSessionMachine`, which owns the session reducer (`sessionMachineReducer`) and composes the phase hooks below, re-exposing their handlers to the page:

| Hook                  | Owns                                                                                                                                                                                                                                 | Main functions                                                                                                                                                                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `useSessionMachine`   | Orchestrator: session reducer, workflow gates (confirm dialogs), Finalize and Reset. Composes the hooks below and is all `Session.tsx` sees. Its interface is the `SessionMachineSelectors` / `SessionMachineActions` types.         | `beginRecording`, `stopAndFinish`, `uploadAudio`, `generate` → `proceedGenerate` → `runGenerate`, `finalize` → `doFinalize`, `requestReset` → `doResetSession`, `resolveGate`, `editTranscript`, `applyScrub`                                     |
| `useCapturePhase`     | Clips from first tap to end of capture: starting, splitting, finishing, uploading and deleting them, and saving their audio. The only subscriber to `RecorderEvent`s.                                                                | `handleStartRecording`, `rotateClip`, `handlePauseResume`, `handleStopAndFinish`, `handleUploadAudio`, `handleDeleteClip`, `endCapture`. One recording's life (start → saved, and its ordering rules) is React-free in `services/capture/take.ts` |
| `useRecorder`         | One clip's `MediaRecorder`, mic stream, wake lock, `visibilitychange` listener, duration and silence timers. Knows nothing about sessions. Reports through `RecorderEvent`s and `onChunk`.                                           | `start`, `pause`, `resume`, `stop`, `reset`, `teardown`, `finalizeInterrupted`, `subscribeEvents`, `subscribeDuration`, `getDurationSec`                                                                                                          |
| `useTranscript`       | The Transcript: the only writer of its Session fields and on-screen copy, and the audio of the last Capture end. The rules are pure functions in `services/transcript/transcript.ts`.                                                | `captured`, `land`, `revertToLocal`, `edit`, `commitEdits`, `replaceEdits`                                                                                                                                                                        |
| `useTranscriptSource` | Whole-visit transcription passes, reported to `useTranscript`: `backgroundT2` (auto local-Whisper pass via `useBackgroundTranscription`), `runT3` (explicit Nova "Improve with AI", capped 1×/session), `revertToLocal`.             | `runT3`, `revertToLocal`, `backgroundT2`                                                                                                                                                                                                          |
| `useGeneratePhase`    | AI note generation loop + `finalize`/`unfinalize` + section edits, wired to NoteToolbar/NotePanel.                                                                                                                                   | `finalize`, `unfinalize`                                                                                                                                                                                                                          |
| `useActionGuard`      | Anti-double-tap **cooldown only** (`checkActionGuard`, `recordAction`). Lifetime per-session caps are not tracked here — they persist on the Session (`cloudTranscribeCount`, `generateCount`) so they survive reload/Revert/Unlock. | `checkActionGuard`, `recordAction`                                                                                                                                                                                                                |

The first three are large (about 700–850 lines each). Grep for the function you need and read that range, not the whole file.

`AppDataProvider` owns persistence. Slice providers are thin wrappers that give domain-scoped mutators; they read from `appData` and delegate writes back up via `updateXSlice`.

## Why slice providers

Each slice has its own React context, so a change to `notes` does not re-render components that only use `usePatients()`.

## Storage key namespace

Defined in `src/lib/storageKeys.ts`. Every name marked † ends in `:<profileId>` ([Profile-scoped storage](invariants.md#profile-scoped-storage-adr-0007)).

| Store                       | Key / name                      | Contents                                                             |
| --------------------------- | ------------------------------- | -------------------------------------------------------------------- |
| `localStorage`              | `ptnotes.appData` †             | All of `AppData` as one JSON blob, within the browser's ~5 MB budget |
| `localStorage`              | `ptnotes.appData.corrupt` †     | Quarantined copy of data that could not be read                      |
| `localStorage`              | `ptnotes.vault` †               | Wrapped data key and KDF parameters                                  |
| `localStorage`              | `ptscribe-config-sync:<userId>` | Config-sync version record. Plaintext, no clinical data              |
| IndexedDB `ptnotes-audio` † | `recordings`, by clip id        | The finished audio Blob of each clip                                 |
| IndexedDB `ptnotes-audio` † | `recording_chunks`, by clip     | Write-ahead log while recording; cleared after the clip is saved     |

With the vault set up, `AppData` and both audio stores are encrypted with AES-GCM ([Vault](invariants.md#vault-and-at-rest-encryption)).

## AI services

Transcription is local first: [transcription.md](transcription.md) owns that pipeline. This section covers the network side and the models.

### Worker proxy for cloud services

Cloud AI calls flow `browser → our Worker (worker/index.ts) → provider`. The browser never holds the shared provider credentials. Self-hosted providers (`local`, `network`) skip the Worker ([ADR-0011](adr/0011-direct-browser-calls-to-self-hosted-llm-endpoints.md)).

| Browser endpoint       | Provider                                          | Default model         |
| ---------------------- | ------------------------------------------------- | --------------------- |
| `POST /api/transcribe` | Cloudflare Workers AI (`env.AI`)                  | `@cf/deepgram/nova-3` |
| `POST /api/generate`   | Anthropic, OpenAI or Google, by selected provider | `claude-sonnet-4-6`   |

Other generation models are listed per provider in `worker/providers/`.

- **Which key:** signed in, the user's personal key, then the org key, else `401`. The shared server key works in demo mode only, behind the `x-ptscribe-key` gate ([ADR-0009](adr/0009-byok-server-held-provider-keys.md)).
- **`/api/transcribe`** takes raw bytes (`application/octet-stream`), with optional `x-ptscribe-model` and `x-ptscribe-language` headers, and returns `{ text }`.
- **Retries** (client, 5 s → 10 s → 25 s): generation on 500/502/503/504 and never on 429; transcription also on 408/425. Self-hosted calls wait 2 s, then 4 s.
- **Timeouts:** 180 s in the client, 170 s for a generation in the Worker, 45 s for Workers AI. Keep the client's longer than the Worker's so the clinician sees the real error.
- **Prompt caching:** Anthropic calls mark the system prompt `cache_control: ephemeral`, so calls that share a template reuse it.
- **Local development:** `vite.config.ts` proxies `/api/*` to `http://localhost:8787`.
- Provider `'none'` disables cloud calls; local Whisper and hand-written notes still work.

**Defense in depth (all server-side, in `worker/index.ts`):**

- **Origin enforcement** — a _missing_ `Origin` header is denied (browsers always send one on `fetch`, so no-Origin implies a script/curl).
- **Demo gate** — `x-ptscribe-key` must equal `sha256(PTSCRIBE_GATE)`, compared in constant time. This is friction, not authentication.
- **Rate limits** — the `ratelimits` bindings `PREGATE_RATE_LIMITER` (20/min) and `API_RATE_LIMITER` (10/min), plus a global 500/day counter in KV (`RATE_LIMIT`). The KV read-then-write is not atomic; a small overcount is accepted.
- **Model allowlists** — each provider module in `worker/providers/` lists its generation models, and `ALLOWED_TRANSCRIBE_MODELS` lists the transcription ones; both reject any model ID before it reaches a provider.
- **CSP limits injected code, not where data can go** — `script-src 'self' 'wasm-unsafe-eval'`, `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'`. `connect-src` allows any `https:` host and loopback `http:` (plain `http:` elsewhere is upgraded or blocked on HTTPS pages; self-hosted AI servers can live anywhere, [ADR-0011](adr/0011-direct-browser-calls-to-self-hosted-llm-endpoints.md)), so it does **not** stop a compromised dependency from sending data to an attacker's server. Pages get the headers from `public/_headers`, Worker responses from `withSecurityHeaders`; `worker/securityHeaders.test.ts` keeps them identical. The model proxy (`/api/model/*`) is allowlisted to specific HuggingFace repos (`ALLOWED_MODEL_REPOS`) so it can't be abused as an open proxy.

**What the AI may see** is bounded: no name, MRN, ICD-10 code, plan of care or earlier visits. See [workflows.md — AI prompt shape](workflows.md#ai-prompt-shape).

### What runs where (local-first map)

What runs on-device vs. over the network determines what is _instant_ vs. a _wait_ — the main fact for pacing any new UI.

| Capability                                  | Where                                              | Network?                                 | UX character                      |
| ------------------------------------------- | -------------------------------------------------- | ---------------------------------------- | --------------------------------- |
| Data read/write + encryption                | Browser (Repository + vault)                       | No                                       | Instant                           |
| Audio recording, silence-trim, VAD          | Browser (Web Audio + Silero ML VAD)                | No                                       | Instant / background              |
| **T2 local Whisper** (canonical transcript) | Browser Web Worker pool                            | No (model fetched once, then IDB-cached) | **Async wait** (seconds–minutes)  |
| PII scrub (NER)                             | Browser Web Worker                                 | No                                       | Short wait, on demand             |
| Audio playback                              | Browser (Blob from IndexedDB)                      | No                                       | Instant                           |
| T1 live preview                             | Browser Web Worker _(or opt-in Web Speech)_        | No _(Web Speech: browser vendor)_        | Lags speech by a few seconds      |
| T3 Nova ("Improve with AI")                 | Worker → Deepgram                                  | Yes                                      | Async wait, **capped 1×/session** |
| Note generation                             | Worker → chosen provider, or the user's own server | Yes                                      | Async wait, atomic result         |

Once signed in with the models cached, only T3 and cloud note generation need the network. Design loading/empty states around the two real waits — the **T2 auto-pass** (between Capture and Curate) and **Generate** — not around generic "fetching data" spinners.

### AI model catalog

| Model                                                   | Provider                      | Where it runs           | Purpose                                                                                                                                                                          |
| ------------------------------------------------------- | ----------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@cf/deepgram/nova-3`                                   | Cloudflare Workers AI         | Cloudflare edge         | Cloud transcription with speaker diarization (default; Whisper variants `@cf/openai/whisper`, `@cf/openai/whisper-large-v3-turbo`, `@cf/openai/whisper-sherpa` also allowlisted) |
| `Xenova/whisper-tiny.en`                                | HuggingFace / Transformers.js | Browser Web Worker      | Local (on-device) transcription (~40 MB ONNX; default `model.onnx`, no `dtype` needed)                                                                                           |
| `Xenova/whisper-small.en`                               | HuggingFace / Transformers.js | Browser Web Worker      | Optional "Higher accuracy" pass after recording (~249 MB download)                                                                                                               |
| `onnx-community/stanford-deidentifier-base-ONNX` (INT8) | HuggingFace / Transformers.js | Browser Web Worker      | On-device PII scrubbing, default (`onnx/model_quantized.onnx`, ~110 MB)                                                                                                          |
| `Xenova/bert-base-NER` (INT8)                           | HuggingFace / Transformers.js | Browser Web Worker      | On-device PII scrubbing, alternative via `settings.session.piiModel` (~110 MB)                                                                                                   |
| `claude-sonnet-4-6`                                     | Anthropic                     | Cloudflare Worker proxy | Structured note generation                                                                                                                                                       |

Other generation models are listed per provider in `worker/providers/`.

**Model file delivery + caching** — both ML workers fetch through `createModelFetch` (set up in `transformersEnv.ts`), which checks IndexedDB (`ptscribe-model-cache`) first; on miss it requests `/api/model/{org}/{model}/resolve/main/{file}`, then HuggingFace directly if that fails. The Worker (`handleModelFile`) serves from the R2 bucket `ptnotes-models` if present, else proxies from HuggingFace and writes back to R2 (fire-and-forget). R2 keys mirror the HuggingFace URL path so the URL maps to them directly. The app works without seeding (first user per file pays the HuggingFace cold-download); pre-seed with `npx tsx scripts/seed-r2-models.ts`. Verify with `wrangler r2 object list ptnotes-models --prefix "<org>/<model>"`.

**ONNX runtime delivery** — separate from the weights: the runtime ships as hashed static assets. Whisper and PII share the asyncify build (the one transformers.js loads; everything runs on CPU), gzipped to stay under Cloudflare's 25 MiB per-asset limit; VAD uses the plain CPU build. Rules: [invariants.md](invariants.md#model-cache-is-app-global-and-survives-every-reset-path).

## Cross-device config sync (D1)

Registered (non-demo) users persist their **non-clinical** config to Cloudflare D1 so it follows them across devices; orgs carry a policy blob + a shared template/exercise library. **Clinical data and audio never leave the device** — see [invariants.md — D1 config sync](invariants.md#d1-config-sync--clinical-exclusion-has-exactly-one-chokepoint) for the hard boundary and the demo/auth isolation gate.

What syncs:

| Data                                         | Source              | Synced?       | D1 table      |
| -------------------------------------------- | ------------------- | ------------- | ------------- |
| `settings` subtree                           | AppData             | ✅            | `user_config` |
| `clinician` profile                          | AppData             | ✅            | `user_config` |
| custom (`builtin:false`) templates/exercises | AppData             | ✅            | `user_config` |
| built-in templates/exercises                 | regenerated locally | ❌ never sent | —             |
| all patient-linked slices, audio             | AppData / IndexedDB | ❌ **never**  | —             |
| org profile / policy / shared library        | D1                  | ✅            | `org_config`  |

Data flow (client side):

```
ConfigSyncProvider (mounted inside AppDataProvider)
  on login   -> GET /api/config/user -> reconcile(local, server) -> apply | push | noop
  on change  -> projectUserConfig(appData)  [SINGLE clinical-exclusion point]
                -> hash; if changed, debounce ~1.5s -> PUT /api/config/user
  apply       -> write server config back through slice mutators
                 (updateSettingsSlice / updateClinicianSlice /
                  updateTemplatesSlice / updateExercisesSlice) — single write path,
                  one full-replacement write per slice (no add→update chaining)
```

Reconciliation is **blob-level last-write-wins**. The config version (`updatedAt`) lives in a per-user `localStorage` record `ptscribe-config-sync:<userId>`, separate from `AppData.lastModified` (which bumps on patient edits that must not sync). The worker PUT rejects a stale write with `STALE_WRITE` 409.

`OrgConfigProvider` loads `GET /api/config/org` when `currentUser.orgId` is set and exposes `{ policy, sharedTemplates, sharedExercises, canManage, updateOrgConfig() }`. Org templates/exercises stay **in this context, read-only** — they are merged in-place at the consumption surfaces (Templates, Exercises, NewSession, Session) and never written into AppData.

Worker side: `worker/config.ts` handles `GET/PUT /api/config/{user,org}` (org PUT behind `requireManager`); `worker/configLogic.ts` holds the pure validation (size cap, forbidden-key scan, LWW, builtin stripping). The route is session-authenticated like `/api/org/*` — **no `x-ptscribe-key` gate**. Shared worker plumbing (`worker/db.ts` `makeDb`, `worker/caller.ts` `resolveCaller`/`requireManager`/`getSessionUserId`) is reused across org and config routes.
