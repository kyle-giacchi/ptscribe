# Domain & workflows

The clinical domain (entities a PT cares about) plus the state transitions and data changes for every major user journey in PTScribe. Read when adding a new flow, debugging unexpected state, or understanding what owns a particular side-effect.

For canonical names of the phases (Capture / Curate / Generate / Finalize) and clinician-facing concepts (curated transcript, note staleness, Improve with AI, Modifiers, audio retention), see [CONTEXT.md](../CONTEXT.md). This file documents the _implementation_ of that vocabulary.

Each workflow section names the hook(s) that own the relevant handlers.

---

## Domain model

The domain a PT cares about: who is being treated, what was said in the room, what the note records, and what they were prescribed to do at home.

### Patient

A person under care. Demographics + a free-text `notes` field for chart context.

| Field                  | Type                                    | Notes                                                                       |
| ---------------------- | --------------------------------------- | --------------------------------------------------------------------------- |
| `firstName`/`lastName` | string                                  | Required.                                                                   |
| `dob`                  | ms timestamp                            | Optional.                                                                   |
| `sex`                  | `'F' \| 'M' \| 'X'`                     | Optional.                                                                   |
| `mrn`                  | string                                  | Local chart number — optional, never sent to AI.                            |
| `primaryDiagnosis`     | string                                  | Free text. Plays a role in note generation prompts.                         |
| `icd10`                | string                                  | Optional code.                                                              |
| `referringProvider`    | string                                  | Optional.                                                                   |
| `status`               | `'active' \| 'on_hold' \| 'discharged'` | Drives filtering in patient picker (see [Patient status](#patient-status)). |

### Session

One treatment encounter. Owns the audio + transcript and (eventually) the generated `Note`. Status transitions are documented under [State machines](#session-status).

| Field                                    | Type                                                       | Notes                                                                  |
| ---------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------- |
| `patientId`                              | id                                                         | FK into `patients`.                                                    |
| `type`                                   | `'evaluation' \| 'follow_up' \| 'progress' \| 'discharge'` | Drives the default template selection.                                 |
| `date`                                   | ms timestamp                                               | Set when the session is created.                                       |
| `status`                                 | see [State machines](#session-status)                      | State machine.                                                         |
| `clips`                                  | `SessionClip[]`                                            | One per recording or upload. Audio is keyed by `clip.id` in IndexedDB. |
| `transcript` + tier fields               | string                                                     | See [transcription.md — Data fields](transcription.md#data-fields).    |
| `cloudTranscribeCount` / `generateCount` | number                                                     | Lifetime caps, see [Action guards](#action-guards).                    |
| `modifiers`                              | see schema                                                 | Passed into every generate.                                            |
| `noteId`                                 | id                                                         | FK into `notes`. Set on first generate or first manual edit.           |
| `templateId`                             | id                                                         | FK into `templates`. Stamped at session start.                         |

A session can skip transcription entirely if the clinician picks the "Skip / Manually type" entry point or dictates straight into the note editor — in either case the active tier is `'edited'`.

### Note

The structured chart note generated from (or written against) a session's transcript.

| Field         | Type                                                              | Notes                                                           |
| ------------- | ----------------------------------------------------------------- | --------------------------------------------------------------- |
| `format`      | `'soap' \| 'evaluation' \| 'progress' \| 'discharge' \| 'custom'` | Mirrors `NoteTemplate.format`.                                  |
| `sections`    | `{ key, label, body }[]`                                          | One entry per template section. Bodies are plain text/Markdown. |
| `templateId`  | id                                                                | FK to the template the note was generated against.              |
| `finalized`   | boolean                                                           | Locks the editor when true. Toggled by Finalize/Re-open.        |
| `finalizedAt` | ms timestamp                                                      | Stamped when `finalized` flips true.                            |

A note is created lazily — only when the clinician asks the AI to generate, or starts editing manually. Until then the session has `noteId: undefined`. See [Note generation](#note-generation) for the lazy-creation path.

### NoteTemplate

The structure + system prompt for a `Note`. Built-ins (`SOAP`, `Evaluation`, `Progress`, `Discharge`) ship with the app and seed via `defaultAppData()`. Custom templates have `builtin: false`.

`sections[]` defines the section keys that the AI is asked to fill, plus a `promptHint` per section to nudge the model. `systemPrompt` controls overall tone, jargon level, and what to do when the transcript is silent on a topic ("write 'Not assessed' rather than fabricating"). Built-in templates are read-only at the provider level — the UI exposes Clone instead of Edit/Delete.

### Exercise

Reusable item in the home-exercise library. Built-ins seed common PT exercises across body regions; clinicians can add their own.

| Field           | Type                                                                                 |
| --------------- | ------------------------------------------------------------------------------------ |
| `name`          | string                                                                               |
| `region`        | `BodyRegion` (cervical, lumbar, shoulder, knee, …)                                   |
| `category`      | `'strength' \| 'mobility' \| 'stability' \| 'cardio' \| 'neuro' \| 'manual_therapy'` |
| `instructions`  | string — what the patient does                                                       |
| `cues`          | string — coaching pointers                                                           |
| `defaultDosage` | string — e.g. "3 sets of 10, 2x/day"                                                 |
| `videoUrl`      | string — optional reference                                                          |

### PlanOfCare

Per-patient, owns the goals and prescribed exercises that survive across sessions.

| Field                   | Type                                                     |
| ----------------------- | -------------------------------------------------------- |
| `patientId`             | id                                                       |
| `startDate`             | ms timestamp                                             |
| `expectedDischargeDate` | ms timestamp (optional)                                  |
| `goals`                 | `{ id, text, targetDate?, met }[]`                       |
| `prescriptions`         | `{ id, exerciseId, dosage, notes? }[]`                   |
| `active`                | boolean — only one active plan per patient by convention |

### AI prompt shape

`buildUserPrompt` in `src/lib/clinical/prompts.ts` builds the user message:

```
# Patient context
Patient ID: PT-<first 8 characters of the patient id>
Age: <from dob>
Sex: <sex>
Primary diagnosis: <primaryDiagnosis>
Session type: <visit type>

# Previously generated note      ← regeneration only
# What to improve                ← regeneration only, the clinician's feedback

# Today's session transcript
<curated transcript>
```

The system prompt is the template's `systemPrompt` plus its section keys, the diarization note and any Modifiers. The model returns JSON keyed by section; `extractJson()` tolerates markdown fences.

**Bound on what the AI sees** (per [CONTEXT.md §Generation input](../CONTEXT.md#generation-input)): only the above. The patient's **name, MRN, ICD-10 code, chart notes, plan of care and earlier visits are never injected**. A name spoken in the visit is still in the transcript unless the clinician scrubs it. `GenerateNoteArgs.priorNote` exists, but nothing passes it; do not wire it up without changing this bound.

### Manual fallback

Every AI step is optional — the app is usable end-to-end without ever sending data off-device:

- **No transcription provider** → recorder still saves audio; clinician types the transcript or writes the note from memory.
- **No generation provider** → clinician edits sections directly. Note format = the chosen template's format.
- **No recording at all** → clinician opens a session, picks a template, and writes the note straight in the editor.

---

## Session entry points

Recording, Audio Upload, or Skip / Manually type; see [CONTEXT.md §Session entry points](../CONTEXT.md#session-entry-points). They differ only in how the transcript gets into the system, then share the same Curate → Generate → Finalize path. Skip bypasses the [Capture flow](#capture-flow) and hides "Improve with AI" (there is no audio).

---

## State machines

### Session status

```
draft
  ──[start recording]──► recording
  ──[begin transcription]──► transcribing ──► draft   (transcript filled)
  ──[begin generation]──► generating ──► ready        (note draft filled)
  ──[finalize]──► finalized
  ◄──[re-open]── ready                               (unfinalize)
```

`draft` is the resting state between all active operations. A session stays in `draft` while the clinician is editing the transcript or note. `recording` and `transcribing` / `generating` are transient — always resolve back to `draft` or advance to `ready`.

Transitions are owned by `useSessionMachine` (composing `useCapturePhase`, `useTranscriptSource`, and `useGeneratePhase`), driven from `Session.tsx`.

#### Code map (read this before editing the machine)

`useSessionMachine` is a coordinator over three phase hooks and a shared reducer. [architecture.md — Session flow hooks](architecture.md#session-flow-hooks) lists what each hook owns.

**Two separate notions of "phase":**

- **`Session.status`** (persisted) is the lifecycle stage above. It survives reload and drives resume and crash recovery.
- **Reducer slices** (`sessionMachine/types.ts`, in memory) say whether an operation is running or failed right now: `generate.phase`, `transcribe.phase` (T3 only) and `capture.uploadStatus.phase`. T2's phase is not in the reducer; it lives in `transcriptSource.backgroundT2.phase`.

**To add a phase:** (1) slice, enum and actions in `sessionMachine/types.ts`; (2) pure handling in `sessionMachine/reducer.ts`; (3) the side effect in the owning phase hook; (4) expose it on the `SessionMachineSelectors` / `SessionMachineActions` types.

Confirm dialogs are **workflow gates** (`SessionGate` kinds in `types.ts`), opened by the machine and answered through `resolveGate`. Extend `useSessionMachine.test.tsx` when you change a transition.

### SessionClip status

```
pending ──[audio saved to IDB]──► ready
pending ──[save failed / nothing recoverable]──► failed
failed  ──[recovered on next mount]──► ready
```

`transcribing` and `transcribed` remain in the schema for older data; transcription state is tracked per session now.

### Patient status

```
active ──[discharge]──► discharged
active ──[hold]──► on_hold
on_hold ──[re-activate]──► active
```

Purely a label used for filtering in the patient picker. No business logic gates on it except `UNASSIGNED_PATIENT_ID`, which is always treated as active regardless of stored status.

---

## Capture flow

**Owner:** `useCapturePhase`, with `useRecorder` for the microphone

**Recording:**

```
handleStartRecording → startClip
  → append clip { status: 'pending' }, session.status = 'recording'
  → recorder.start (5 s timeslice)
      → each slice: audioRepository.appendChunk   ← write-ahead log
      → each chunk: live preview (T1)
finishRecording
  → recorder.stop, drain T1
  → audioRepository.save(clipId, blob), then clearChunks
  → clip.status = 'ready', session.status = 'draft'
```

Pausing leaves both statuses alone. `rotateClip` splits a long recording into another clip without stopping the visit.

**Upload** (`handleUploadAudio`): refuse files over 25 MB (`MAX_AUDIO_BYTES`), append a `pending` clip, probe the duration, save the Blob, mark it `ready`, set `session.status = 'draft'`. From there it is identical to a recorded clip.

**End of Capture:** `runCaptureEnd` silence-trims each clip and merges them, which starts [T2](transcription.md#t2--local-whisper-auto-pass-usebackgroundtranscription). The clinician sees `UploadProcessingView` until T2 finishes and only then reaches Curate (the contract is in [CONTEXT.md §Capture phase](../CONTEXT.md#capture-phase)). If T2 fails the screen offers Retry or Go to Notes. **Not built:** the richer failure dialog with a cloud option described in CONTEXT.md §T2 failure handling.

### Auto-stop

`useRecorder` reports `{ type: 'stopped', reason }` through `subscribeEvents`; `useCapturePhase` finishes the clip exactly as for a manual stop. Reasons other than `manual` cover:

- the hard cap, `settings.recordingLimits.maxMinutes`, counted across split clips
- silence for `idleAutoStopMinutes` (0 disables)
- a MediaRecorder error or OS interruption (`interrupted`)
- the microphone going away (`micDisconnected`)

`backgrounded`, `softWarn` and `silenceStart` / `silenceEnd` are advisories. They show a notice and do not stop recording.

### Crash recovery

**Owner:** `useAudioRecovery`, once per session mount. It looks at every `pending` or `failed` clip:

- a complete saved Blob, or else the write-ahead chunks → saved as the clip's audio, chunks cleared, clip `ready`
- nothing stored → clip `failed`
- storage error → clip `failed`, audio left in place, and the clinician is told to free space and reopen

---

## Note generation

**Owner:** `useSessionMachine` (`generate` → `proceedGenerate`) and `useGeneratePhase` (`runGenerate`)

1. Gates: if a note exists and nothing changed since it was generated, feedback is required (`generate-feedback`); if something changed, the clinician chooses append or replace (`generate-overwrite`). The PHI confirmation (`phi-confirm`) comes last, until it is dismissed for good.
2. Guards: a template, a non-empty transcript, the cooldown and `MAX_GENERATES_PER_SESSION`.
3. `generateNote` calls `POST /api/generate` (`anthropic`, `openai`, `google`) or the user's own server (`local`, `network`).
4. On success the sections are written, the transcript and modifiers used are recorded for [Note staleness](../CONTEXT.md#note-staleness), `generateCount` goes up and `session.status = 'ready'`. On error the status returns to `draft`, and no note is created.

**Lazy creation:** the `Note` row is created on the first generation or the first section edit. Until then `session.noteId` is undefined.

---

## Finalization

**Owner:** `useGeneratePhase.finalize` / `unfinalize`

```
finalize()
  → guard: missingRequiredLabels must be empty (template required-section check)
  → ensureNote()                    ← creates note if somehow absent
  → finalizeNote(note.id, compactNote)  ← finalized flags; snapshot text → generatedFromTranscriptHash
                                         (text kept if the note is stale)
  → patchSession: status = 'finalized', finalizedAt, compactSession
                  ← effective transcript only; tiers, editedTranscript and clip copies dropped
```

Finalize is refused while recording, transcribing, or generating. Adding audio or running "Improve with AI" on a finalized session applies the same restore as Re-open when the new text lands. Sessions finalized before compaction existed are left as they were.

```
unfinalize()
  → unfinalizeNote(note.id, thawNote)   ← note.finalized = false; snapshot text restored if it matches the hash
  → patchSession: status = 'ready', thawSession  ← kept transcript re-frozen as t2 (or t3)
```

Post-finalization edits are tracked by `note.editedAfterFinalizedAt` (first-edit timestamp) and `note.editedAfterFinalizedCount` (incremented per save).

---

## Demo mode completion

Finalizing the demo patient's session in demo mode discharges that patient and opens `DemoCompleteModal` (from the `note/finalized` machine event in `Session.tsx`). "Start fresh" clears the demo session, note and audio and seeds them again; the other choice keeps them. Sessions have no delete button elsewhere; Reset empties a session instead.

---

## Action guards

| Action              | Lifetime cap per session          | Counter                        |
| ------------------- | --------------------------------- | ------------------------------ |
| Cloud transcription | `MAX_TRANSCRIBES_PER_SESSION` = 1 | `Session.cloudTranscribeCount` |
| Note generation     | `MAX_GENERATES_PER_SESSION` = 10  | `Session.generateCount`        |

The counters persist on the Session, so Revert, Re-open and reload do not reset them ([CONTEXT.md §Cloud-transcription cap](../CONTEXT.md#cloud-transcription-cap)). `useActionGuard` adds only a 3 s double-tap cooldown. T2 bypasses both. Demo mode disables cloud transcription outright.
