# Invariants

Non-obvious rules that break things silently if violated. Read before editing any cross-cutting concern.

## Provider nesting order

`App.tsx` nests providers in this order (outermost first):

```
ErrorBoundary > BrowserRouter > AuthProvider > Routes
  AppGate (demo mode) or RequireAuth (everything else)
    ProfileResolver            <- picks the storage namespace
      NotificationsProvider
        VaultGate              <- unlocks the data key
          AppDataProvider      <- owns AppData reads and writes
            ConfigSyncProvider > OrgConfigProvider
              Clinician > Patients > Sessions > Notes > Templates
                > Exercises > Plans > Measurements > Settings
                DebugDrawerProvider > DemoBootstrap > FirstRunGuard > app routes
```

- `ProfileResolver` before `VaultGate` before `AppDataProvider`: the namespace must be known before the vault opens, and the vault must open before data loads.
- Slice providers call `useAppData()`, so they must stay inside `AppDataProvider`. Their order among themselves does not matter.
- `FirstRunGuard` uses `useClinician()`, so it stays inside `ClinicianProvider`, directly around the app routes.

## Single write path

Components **never** call `localStorage` or IndexedDB directly.

Correct flow for AppData:

```
component event
  -> slice provider mutator (e.g. addPatient, finalizeNote)
    -> AppDataProvider.updateXSlice(next)
      -> setAppData + scheduleSave (300 ms debounce)
        -> DataRepository.save(next)
          -> safeLocalStorage.setItem(STORAGE_KEYS.appData, json)
```

Correct flow for audio Blobs (too large for localStorage):

```
component event (recorder stop)
  -> audioRepository.save(clipId, blob)
    -> IndexedDB, `recordings` store of audioDbName()
```

Bypassing any step in the AppData chain — especially writing to `localStorage` from a component or hook — breaks the debounce, skips `lastModified` stamping, and creates two sources of truth.

**Session mutations go through `useSessionPatcher`.** The hook provides three stable, memoized callbacks (`patchSession`, `patchClips`, `patchClip`) that automatically scope writes to the current `sessionId` and stamp `updatedAt: Date.now()` on every mutation. Calling `updateSessionsSlice` directly from a hook or component skips the timestamp stamping and scatters the scoping logic. Always use `useSessionPatcher` for session and clip writes.

## Schema validation at boundaries

`DataRepository.load()` is async and runs `migrate()`, then `AppDataSchema.safeParse`. If either fails, the stored data is copied to the quarantine key and `load()` returns `null`, so `AppDataProvider` starts from `defaultAppData()`. If that copy could not be written, saves stay blocked so the original is not overwritten. Do not remove that block.

- **Load boundary**: `DataRepository.load()` — always validated.
- **Import boundary**: any import from a backup file must go through the same `AppDataSchema.safeParse` path before touching state. `Settings` page does this before calling `bulkUpdate`.
- **In-memory mutations**: skip validation. Zod is called only at I/O boundaries.

Do not call `AppDataSchema.parse` inside render loops or on every state update — it is expensive and unnecessary.

## Slice mutator pattern

Every list-shaped slice provider exposes `addX(entity)`, `updateX(id, patch)` (shallow merge) and `removeX(id)`, all delegating to `updateXSlice` on `AppDataProvider`.

Pass an updater function (`(prev) => next`), not a value built from render state: two mutations in one tick would otherwise overwrite each other. Returning the same reference skips the save. Use `bulkUpdate` for multi-slice writes such as a JSON import.

## Built-in entities

`TemplatesProvider` and `ExercisesProvider` both seed records with `builtin: true` from `defaultAppData()`. Provider-level guards enforce:

- `update` short-circuits if the target has `builtin: true` (returns the existing record unchanged).
- `remove` filters out only non-builtin records (`e.id !== id || e.builtin`).

UI surfaces this as a Lock badge with a Clone action instead of Edit/Delete. Do not bypass these guards — built-ins are the safety net for clinicians who delete their own templates.

## First-run guard

`FirstRunGuard` checks `clinician.name.trim() === ''` on every render. When true and the current path is not `/setup`, it issues a `navigate('/setup', { replace: true })`.

- It must wrap the `<Routes>` element; do not move it inside a specific route.
- Do not add "bypass" links or `?skip` query params that skip setup — the guard exists to ensure the clinician profile is populated before the app can render notes.
- The guard runs after the first render (inside `useEffect`), so there is a single frame where children render before the redirect fires. Components must tolerate an empty clinician name.

## Profile-scoped storage (ADR-0007)

All on-device data is partitioned into cryptographically-isolated **Profiles** (CONTEXT.md §Profiles and multi-user devices). Every localStorage key and the audio IndexedDB are suffixed with the active profile id (`ptnotes.appData:<profileId>`, `ptnotes-audio:<profileId>`, etc.).

- **One chokepoint for the active id.** `src/lib/profile/profileId.ts` owns the active profile id. `resolveProfileId()` derives it: demo build → `test-user` (marker set) or `demo`; non-demo build → the authenticated user id, else `local`. Never read the marker or branch on demo/auth to pick a namespace anywhere else.
- **Keys resolve through `storageKeys.ts`.** `STORAGE_KEYS.*` are **getters** that suffix the base string with `getActiveProfileId()` at access time; `AudioRepository` opens `audioDbName()`. Do not hardcode a `ptnotes.*` string or the bare `ptnotes-audio` DB name — it would escape the profile namespace. (`ptnotes.gate` is the one intentional exception: the demo AppGate code is device-global.)
- **`ProfileResolver` is the gate.** It sits outermost in `AppProviders` (outside `VaultGate`), waits for the BetterAuth session to resolve in non-demo builds before choosing a namespace, then `commitActiveProfile()`s the id. A profile **change** mid-page-life (login/logout/switch) forces a full `window.location.reload()` — the only safe teardown of the in-memory vault DEK + cached IDB handle. `signOut()` likewise reloads. Do not hot-swap profiles via React state.
- **`demo` and `test-user` are separate profiles** that share the `DEMO_USER` auth identity but never share storage — this is what stops demo↔test↔real data bleed.
- The Whisper **model cache (`ptscribe-model-cache`) stays app-global** and un-scoped (non-PHI, see [model-cache rule](#model-cache-is-app-global-and-survives-every-reset-path)). The legacy un-suffixed pre-Profile keys are purged once by `purgeLegacyUnscopedStorage()` (greenfield — no migration).

**Two load-bearing assumptions make the destructive paths in this area safe. Both are unguarded by the type system — do not invalidate either without doing the matching work:**

- **`legacyCleanup` assumes greenfield (no production users existed pre-ADR-0007).** `purgeLegacyUnscopedStorage()` _deletes_ the un-suffixed `ptnotes.*` keys and the legacy `ptnotes-audio` DB on first boot — it does **not** migrate them. This is correct only because no non-demo build ever shipped to real users. If a pre-Profile production build ever did ship (or ships before this is revisited), this function destroys those users' vault + clinical data irreversibly on upgrade. Anyone who breaks the greenfield assumption must convert this purge into a migration first.
- **The demo auto-unlock wipe is safe _only because_ it is profile-scoped.** `VaultGate`'s `resetLocalDataForDemo()` removes `STORAGE_KEYS.vault/.appData/.pageModes` and clears the audio DB — but those getters resolve to the **`demo`/`test-user`** namespace, never `local`/`<userId>`. It fires when an initialized vault won't open with the demo passphrase. This is only reachable in demo mode, and only destroys demo data, **provided `getDemoPassphrase()` stays deterministic and unchanging** — if the demo passphrase ever changes, existing demo vaults stop opening and get wiped (acceptable: demo data), but the wipe must never be allowed to target a real profile's namespace.

## Storage cap and audio offload

`safeLocalStorage.setItem` throws if the serialized JSON of a single object exceeds 5 MB (`MAX_OBJECT_BYTES`). The throw is intentional — it surfaces the problem rather than silently dropping data.

Audio is too large for localStorage and lives in IndexedDB, one Blob per clip id. `AudioRepository` is the only code that touches that store. `resetAll` clears both stores.

## ID generation

Use `crypto.randomUUID()` inline. Never `Date.now()`, counters or `Math.random()`: they collide in fast batch inserts and across imports.

## AI calls go through the Worker proxy

Cloud transcription (Workers AI) and note generation (Anthropic, OpenAI or Google) go through our Worker, which holds the provider credentials. Endpoint details are in [architecture.md — Worker proxy](architecture.md#worker-proxy-for-cloud-services).

- **Never call a cloud provider directly from the browser.** Use `apiFetch` in `src/lib/apiClient.ts`.
- **The one sanctioned direct path** is `src/services/ai/client/openaiCompat.ts`: the `local` / `network` providers call the user's own OpenAI-compatible server, with no Worker, no `x-ptscribe-key` and `credentials: 'omit'`. There is no shared credential to protect, and proxying would put PHI on our infrastructure for nothing. Signed-in accounts only (`useSelfHostedAllowed`). A self-hosted failure never falls back to cloud by itself. See [ADR-0011](adr/0011-direct-browser-calls-to-self-hosted-llm-endpoints.md).
- **A signed-in user never spends the shared server key.** Resolution is personal key → org key → blocked. Only demo mode uses the shared key, behind the `AppGate` code, which is friction and not authentication: anyone can derive it from the bundle.
- **PHI at the providers.** Know this before enabling cloud paths in a regulated deployment:
  - Workers AI / Deepgram receives the session audio for "Improve with AI".
  - The chosen generation provider receives the transcript. For Anthropic the system prompt is cached for about 5 minutes; the transcript is in the user message and is not cached. Keep patient data out of templates and Modifiers.
  - **This codebase assumes no BAA.** A HIPAA deployment needs one with Cloudflare and with every generation provider in use. Without them, use local Whisper with provider `'none'` or a self-hosted model.
  - PII scrubbing is started by the clinician, so the default path can send unscrubbed text.

## Vault and at-rest encryption

When the vault is unlocked, **everything persisted goes through AES-GCM**. The encryption boundary lives inside the Repository layer — callers above it always see plaintext.

- `DataRepository.save/load` round-trips `STORAGE_KEYS.appData` through `vault.encryptUtf8 / decryptUtf8`. The on-disk envelope shape is `{ v: 1, iv, ciphertext }`.
- `AudioRepository` round-trips both `recordings` and `recording_chunks` Blobs through `vault.encryptBlob / decryptBlob`. `saveRaw` / `loadRaw` are the only paths that bypass encryption and are migration-only.
- Do not add a second persistence path. A direct `safeLocalStorage.setItem('ptnotes.appData', ...)` or `idb.put` outside `AudioRepository` writes plaintext into a database the rest of the app expects to be encrypted, and the next load will mis-route it through the wrong codec.

Key lifecycle (see `src/lib/vault/`):

- KEK = Argon2id over the clinician's passphrase (16-byte salt, 64 MiB / t=3 / p=1). DEK = random AES-GCM-256 key, wrapped under KEK and persisted at `STORAGE_KEYS.vault`.
- The unwrapped DEK lives in memory only. Tab close evicts it; the next mount requires the passphrase (or recovery code) again. A **recovery code** (ADR-0003) wraps the _same_ DEK under a second Argon2id-derived KEK, stored as `recovery` in the vault envelope — so a forgotten passphrase is recoverable on-device or via a portable backup. Losing _both_ the passphrase and the recovery code still wipes access. The DEK is unwrapped **extractable** so it can be re-wrapped (changePassphrase, recovery-code generation); safe because any code in an unlocked tab already holds full decrypt power. **No idle-timeout relock exists** — a recording in progress is never interrupted by a vault prompt. If idle-locking is ever reintroduced, it must define WAL-chunk behavior during the locked window.
- `vault.isUnlocked()` is the gate. Repository methods that detect a locked vault while encrypted data exists must return `null` rather than crash, so `AppDataProvider` can fall through to `defaultAppData()` and let `VaultGate` prompt for the passphrase.

Legacy plaintext migration (one-shot):

- `DataRepository.load()` calls `looksLikeEnvelope(raw)` to distinguish encrypted JSON from pre-vault plaintext. Plaintext loads succeed without the vault, then `migrateLegacyPlaintext()` (called from `VaultGate` on first setup) re-saves under the new key.
- `AudioRepository.maybeDecrypt` checks for the WebM magic bytes (`0x1a 0x45 0xdf 0xa3`) on the leading bytes; matches are passed through as plaintext for that single read, then re-encrypted on next save.
- After all data has been re-saved post-vault, every byte at rest is ciphertext. Any future migration that mass-rewrites stored data must be vault-aware.

## Recorder lifecycle (wake lock + visibility)

`useRecorder` owns three resources for the duration of a clip: the `MediaRecorder`, a `'screen'` `WakeLockSentinel`, and a `visibilitychange` listener. All three must be released on every exit path — `stop`, `reset`, error, and unmount — via `teardown()`.

- Wake lock is acquired after `recorder.start()` and tracked in `wakeLockRef`. Browsers auto-release it on `visibilitychange → hidden`; the visibility handler re-acquires it on return-to-foreground only if `recorderRef.current?.state === 'recording'`. Any rewrite that adds a new recorder state must update this gate.
- Wake lock is best-effort. `acquireWakeLock` returns `null` when the API is unavailable or denied. Recording must continue regardless. Do not throw on wake-lock failure or block the start path on it. **Browser support:** the Screen Wake Lock API is unavailable on iOS Safari ≤ 16.3 and on any non-secure context — those clients record without a lock and may screen-lock on long sessions; this is expected and is not a bug to chase.
- The visibility handler also emits a `{type: 'backgrounded'}` event on `subscribeEvents` the first time the tab is hidden during a clip (guarded by a one-shot ref, not re-emitted on repeat hide/show cycles within the same clip). `useCapturePhase` owns the derived `backgrounded` boolean that `useSessionMachine`'s `showBackgroundWarning` selector reads to surface a "verify duration" warning. The guard is reset only by the next `start()` or `reset()` — do not clear it on `visibilitychange → visible`.
- `useRecorder` exposes stop reasons and advisories (soft-warn, silence start/end, backgrounded) through `subscribeEvents(cb)`, a multi-subscriber stream (same `Set<callback>` shape as `subscribeDuration`) rather than boolean fields — several of these can be true simultaneously (e.g. backgrounded _and_ hard-capped), which a single snapshot field can't represent. Callers must subscribe before the event fires; nothing is replayed or coalesced.

## Destructive actions use inline confirmation

Never call native `confirm()`. All destructive or overwrite actions use an inline caution banner rendered in place of (or adjacent to) the triggering button.

Use `ConfirmBanner` (`src/components/sessions/ConfirmBanner.tsx`). Its anatomy:

```tsx
<div
  role="alert"
  className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-1.5 text-xs"
  style={{
    borderColor: 'var(--color-caution)',
    background: 'color-mix(in oklab, var(--color-caution) 8%, transparent)',
  }}
>
  <AlertTriangle
    size={13}
    strokeWidth={2}
    style={{ color: 'var(--color-caution)', flexShrink: 0 }}
  />
  <span style={{ color: 'var(--color-pt-amber-fg)' }}>Descriptive warning text.</span>
  <div className="ml-auto flex items-center gap-1.5">
    <button className="btn btn-ghost py-0.5 text-xs" onClick={cancel}>
      Cancel
    </button>
    <button className="btn btn-primary py-0.5 text-xs" onClick={confirm}>
      Yes, [action]
    </button>
  </div>
</div>
```

The guard state (`pendingDelete`, `pendingOverwrite`) is local `useState` in the component that owns the action. Confirm handlers clear the guard then call the actual action. Cancel handlers clear the guard only. Session-level confirmations (overwrite, stale Finalize, reset) are workflow gates owned by `useSessionMachine`, shown as dialogs.

## Local-first transcription

**Every session, recorded or uploaded, is transcribed by local Whisper automatically, whatever provider is configured.** Cloud transcription is a separate, explicit action on top. The pipeline is described in [transcription.md](transcription.md).

- **Do not gate the background pass behind a provider check.** Users without a cloud provider would get no transcript.
- **Do not skip `runCaptureEnd` for uploads.** It builds the merged, silence-removed audio, which both T2 and "Improve with AI" need. Without it the "Processing audio" screen hangs.
- **A deleted clip must not leave the device.** The merged audio records its `clipIds`; `runT3` rebuilds it when one is gone. Its words stay in the transcript text.
- **Do not pre-compute the speed-up.** It is applied to the merged audio only when a cloud pass runs.

### Machine-tier promotion order

**For the same audio, a machine result may become the active baseline only if no higher tier has already produced output.** The order is T1 (live) < T2 (local Whisper) < T3 (cloud). `landTier` in `src/services/transcript/transcript.ts` is the only place that decides this. Producers report their text through `land` on `useTranscript` and write nothing themselves.

- **Newer audio wins over a higher tier.** T2 over audio that T3 never heard replaces the cloud text, because the cloud pass is spent and the new recording would otherwise be missing ([CONTEXT.md](../CONTEXT.md#re-opening-capture-from-curate)). T3 for older audio is dropped once T2 has covered the newer audio. Audio is compared by object identity, so do not copy a `CapturedAudio`.

- **The guard reads the frozen `t1/t2/t3Transcript` fields, not `activeTranscriptTier`.** The fields are evidence of which tiers ran. The active tier is a pointer that Revert, Re-open and edits move.
- **The Transcript has two copies,** the Session and the reducer's on-screen document. `writeTranscript` in `useTranscript.ts` updates both. Do not patch those fields by hand.
- **Edits made before the capture began are replaced; edits typed since stay on top** of a T1 or T2 result. T3 replaces all edits.
- **Nothing lands on a `finalized` session.** Anything that adds audio must set the status back to `draft` first, or its text is dropped.
- **`null` means the result must be dropped:** write nothing. Re-running the same tier may replace its own result.

### Worker pool and device guards

True parallelism requires one worker per concurrent inference job. The ONNX runtime session inside `whisper.worker.ts` is not concurrency-safe on a single worker — a second `transcribe` message posted while the first is in flight will corrupt or block the session. `transcribeFloat32Parallel` therefore spawns a pool of independent workers, each holding its own model instance.

**Pool-size formula** (computed once per call from `navigator.hardwareConcurrency` and `navigator.deviceMemory`):

| Condition                                       | Pool size                 |
| ----------------------------------------------- | ------------------------- |
| `deviceMemory < 4` OR `hardwareConcurrency ≤ 4` | 1 (sequential)            |
| `hardwareConcurrency ≤ 8`                       | 2                         |
| `hardwareConcurrency > 8`                       | 3 (capped at chunk count) |

Rationale: each worker loads a full copy of the whisper-tiny ONNX weights (~40 MB). On devices with less than 4 GB RAM, or on constrained environments like iOS WKWebView, loading multiple 40 MB models risks OOM — pool size 1 eliminates that risk entirely. Mid-range devices cap at 2; high-core-count desktops get 3. Pool size is always capped at the actual chunk count so idle workers are never spawned.

**Shared state across pool workers.** `_pending` (the in-flight job map) and `_idCounter` are owned by the calling context (the main thread or a coordinator), not by the workers themselves. Each job gets a unique `_idCounter`-derived ID before dispatch; workers reply with that ID so the promise can be resolved. Since IDs are unique and the map is never touched by workers directly, this is safe with any pool size.

**Sequential fallback.** When pool size resolves to 1, `transcribeFloat32Parallel` routes through the same single-worker path as the non-parallel `transcribeFloat32`. No special case required — the pool loop with N=1 is equivalent.

**A non-default model owns its workers.** `transcribeFloat32Parallel` creates them for the one call and terminates them, never the singleton or `_pool`, so the live preview's worker never swaps models. It preloads the first alone so the others load from cache, and any failed chunk throws rather than returning ''.

**Whisper is CPU-only.** WebGPU was about 2x slower on an RTX 3090 and downloads about 4x more.

**Do not collapse the pool back to a singleton** as a "simplification." Low-end and low-memory devices already get pool size 1 automatically via the formula above. Removing the pool and hardcoding N=1 breaks parallel throughput for capable devices with no benefit to constrained ones. The complexity is load-bearing.

### Overlap rules live in `useSessionActivity`

Which actions wait for the mic, a finishing take, an upload or an AI call is one table in `src/hooks/useSessionActivity.ts`; add new session actions there. Reset does not wait for an AI call: it ends the run, so every AI call must go through `runAiCall` with a `runSignal`, or its late result can refill the reset session.

### Model cache is app-global and survives every reset path

The Whisper weights live in their own IndexedDB database, **`ptscribe-model-cache`** (`modelCache.ts`), distinct from `ptnotes-audio` (clip audio) and from `localStorage` (AppData). It is the **sole** cache for the weights — the Workbox SW matches `/api/model/*` as `/\/api\/.*/ → NetworkOnly` _first_, so the service worker never caches them. It is scoped to **neither a `Session` nor a patient**; it is app-global infrastructure. See [ADR-0002](adr/0002-whisper-model-cache-persistence.md).

Rules:

- **No reset path may clear `ptscribe-model-cache`.** `doResetSession` (`useSessionMachine`), demo "Start fresh" (`DemoBootstrap`), and Settings' "Erase ALL local data" (`Settings.tsx`, which calls `audioRepository.clear()`) must all leave it intact. The model is a public, non-PHI asset — preserving it across a full wipe leaks nothing and keeps local transcription instantly ready. A regression test guards this; do not "fix" it by adding a blanket clear-all.
- **`navigator.storage.persist()` is requested for all users at startup** (demo, unauthenticated, authenticated), idempotently. It is the only defense against the browser evicting the weights from IDB. Do not re-gate it behind auth/demo.
- **The `ml-assets` Workbox cache has no `maxAgeSeconds`.** The onnxruntime WASM runtime must not time-expire (Workbox's expiration plugin purges proactively, independent of storage pressure). Rely on `maxEntries` LRU only; content-hashed filenames make a stale entry benign. Import runtime files with `?url`; never copy them to an unhashed path, or returning users keep an old runtime under new JS.
- **Model requests go through `env.fetch` (`createModelFetch` in `modelCache.ts`).** transformers.js captures `globalThis.fetch` at import, so patching the global does nothing. Never cache the reply to a `Range` request: transformers probes file sizes with `bytes=0-0`.
- **Cache files are stored as Blobs.** Chrome rejects any IndexedDB value over ~133 MB, `whisper-small.en`'s decoder is 157 MB, and cache errors are swallowed, so a plain `ArrayBuffer` would mean a silent re-download on every use.
- **The transformers.js wasm runtime ships gzipped** (`gzippedOrtWasm` in `vite.config.ts`, unpacked by `loadOrtRuntime`). Raw, it is over Cloudflare's 25 MiB per-asset limit and `wrangler deploy` fails. The `onnxruntime-web-use-extern-wasm` resolve condition stops Vite from emitting the raw copy as well.
- **Cache is cleared only on load _exhaustion_, never on a transient retry.** `createModelFetch` is strictly cache-first with no bypass, so a corrupt file is otherwise permanent. The auto-retry inside `whisperLoader` must stay cache-preserving (it handles the `pipelineLoadPromise` init race); only genuine exhaustion — and the explicit Settings "Clear & re-download model" / gate "Retry" — clears the store. A `CACHE_VERSION` stamp evicts stale files on a deliberate model swap.

## Type changes ripple

Domain types are `z.infer`red from `src/schemas/index.ts`; `src/types/index.ts` re-exports them. To add a field:

1. Add it to the Zod schema as `.optional()` or with a `.default()`. Existing data must still parse.
2. Add it to `defaultAppData()` and other factories if it needs a value there.

**A required field with no default locks every existing user out of their data:** the whole blob fails `safeParse` and is quarantined. Renaming or narrowing a field does the same.

**Do not bump `APP_DATA_VERSION` on its own.** There is no migration ladder: `migrate()` rejects any version other than the current one. A breaking change needs a real migration step in `src/utils/migrations.ts` in the same commit.

## PII scrubbing model

Two on-device models exist, chosen by `settings.session.piiModel`:

- **Default when unset:** `onnx-community/stanford-deidentifier-base-ONNX` (`PRIVACY_FILTER_MODEL`, q8, ~110 MB), trained on clinical records. It finds names, places, organizations, dates and IDs.
- **Also offered:** `Xenova/bert-base-NER` (q8, ~110 MB). It misses dates and most IDs, and wrongly removes far more PT terms. Both can take a test name such as "Lachman" for a person.

The regex pass covers emails, phones, SSNs, labelled record, claim, policy and member numbers, and long numbers read out as words. It leaves dates and ZIP codes to the model on purpose, because they collide with clinical numbers.

Rules:

- **Models load lazily**, on the clinician's first deep scan. Do not preload them at boot.
- **Unload the model after each scan** (`releasePIIModel`), so a phone does not hold it alongside Whisper. The files stay cached.
- **A deep scan keeps running when its window closes.** Apply its result only if the transcript still equals the text that was scanned.
- **The model gives no character offsets, and silently ignores text past its token limit.** `nerSpans.ts` handles both: `tokensToSpans` locates tokens in the text, `chunkText` splits long transcripts. Do not read `start`/`end` from the pipeline output.
- **The cached model fetch (`transformersEnv.ts`) always runs, in dev too.** Do not gate it to production.
- **Resolve the saved choice with `resolvePiiModel`**, never by reading `piiModel` directly: config sync applies settings without validating them, so a retired model id can still arrive.
- **R2 keys mirror the HuggingFace path** (`<org>/<model>/resolve/main/<file>`). `npx tsx scripts/seed-r2-models.ts` seeds them. A different prefix makes every request miss R2.
- **`openai/privacy-filter` does not load on WASM** (missing operation `GatherBlockQuantized`). Do not offer it again without testing it in the browser.
- **Compare models before changing the default:** [Comparing PII models](transcription.md#comparing-pii-models).
- `env.useBrowserCache` stays `false`: `createModelFetch` owns caching, in IndexedDB.

## D1 config sync — clinical exclusion has exactly one chokepoint

Registered (non-demo) users sync **non-clinical** config to D1 so it follows them across devices: the `settings` subtree, the `clinician` profile, and **custom (non-builtin) templates/exercises only**. Orgs carry a policy blob + a shared template/exercise library. Patient data (`patients`, `sessions`, `notes`, `plans`, `measurements`) and audio **never** reach D1 — this is the same hard boundary as the rest of the app, enforced here at two layers:

- **Client (the single source of truth):** `projectUserConfig(appData)` in `src/services/configSync.ts` is the **only** place the sync payload is built. It allowlists the four synced subtrees — it does not blocklist. Adding a new synced field means editing this one function; adding any other field to `AppData` is automatically excluded. Do not construct a config payload anywhere else.
- **Worker (defense in depth):** `parseConfigBlob` in `worker/configLogic.ts` rejects any blob carrying a forbidden top-level key (`patients`/`sessions`/`notes`/`plans`) and enforces `MAX_CONFIG_BYTES`. `sanitizeCustomEntities` drops anything with `builtin: true` — the server never stores built-ins even if a client sends them.

**Demo / test-user / unauthenticated / no-org sessions make ZERO `/api/config/*` requests.** The isolation gate lives in `ConfigSyncProvider` (and `OrgConfigProvider`, which additionally requires `currentUser.orgId`):

```ts
if (isDemoMode() || !isAuthenticated || !currentUser || currentUser.id === DEMO_USER.id) return; // ConfigSyncProvider
// OrgConfigProvider adds: || !currentUser.orgId
```

A test asserts the zero-fetch property for all four cases — do not weaken it. Profiles already keep demo data apart from real data; this gate also stops demo config from reaching D1.

**Reconciliation is blob-level last-write-wins.** The config version (`updatedAt`) is tracked in a **per-user** localStorage record `ptscribe-config-sync:<userId>` — deliberately **not** `AppData.lastModified`, which bumps on patient edits that must not trigger a config push. A fresh device has no record ⇒ `localUpdatedAt = 0` ⇒ the server always wins on first pull. Push is debounced (~1.5 s) on change; pull runs on login. The worker PUT rejects a stale write (`incoming.updatedAt < stored.updatedAt`) with `STALE_WRITE` 409.

**Org templates/exercises resolve in-place — never written to AppData.** Shared library entries live only in `OrgConfigProvider` context (read-only, "like built-ins but sourced from the org"). The session-template resolution merges them (`allTemplates = [...local, ...sharedTemplates]`) so an org-template-backed session generates against the right template; cloning is the only path that copies one into local AppData. Do not persist org entries into `AppData` — that would route org-owned data through the user's sync payload.

## Remote D1 migrations — `0002` is destructive; never blindly run `migrations apply --remote`

`migrations/0002_fix_column_casing.sql` **`DROP TABLE`s** `user`, `account`, `passkey`, `session`, and `verification` and recreates them empty. It is safe only as the second step of a from-scratch migration run on a virgin database.

If the remote `ptscribe-auth` D1 has no `d1_migrations` tracking table, as when it was first provisioned, `wrangler d1 migrations apply ptscribe-auth --remote` believes nothing has been applied and re-runs **0001 + 0002**, wiping every registered user and passkey in production.

Rules for remote D1:

- **Always run `wrangler d1 migrations list ptscribe-auth --remote` first** and read what it proposes. If it lists `0001`/`0002` against a database that already has populated auth tables, **stop** — the tracking table is missing or out of sync. Do not proceed with `migrations apply`.
- To add genuinely-missing additive tables, apply the specific files directly: `wrangler d1 execute ptscribe-auth --remote --file migrations/000N_*.sql -y`. Every migration from `0003` on is purely `CREATE TABLE/INDEX IF NOT EXISTS` (idempotent), so direct execution is safe and repeatable.
- The remote tracking table was bootstrapped on 2026-05-27, so `migrations list --remote` should show only migrations that are really new. `0006` and `0007` came later; trust the `list` output, not this file, for what is applied. If you recreate the remote DB, bootstrap the table again first.
- Local dev (`--local`) already has an intact tracking table; `wrangler d1 migrations apply ptscribe-auth` (no `--remote`) is the normal local flow.
