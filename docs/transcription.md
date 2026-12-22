# Transcription

How audio becomes text in PTScribe: three machine tiers plus the clinician's edits, stored independently, with one active transcript. This file owns the tier flows; the rules that must not be broken are in [invariants.md — Local-first transcription](invariants.md#local-first-transcription).

## Tiers

| Tier       | Source                                                                 | When it runs                                                                        | Network                                         |
| ---------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------- |
| **T1**     | Live preview: recorder chunks → `whisper-tiny.en` in a Web Worker      | During recording; drained on pause and stop                                         | None (Web Speech opt-in uses the browser's own) |
| **T2**     | Local Whisper over the whole visit: same model, in-browser worker pool | Automatically, once `runCaptureEnd` has produced the merged audio                   | None                                            |
| **T3**     | Deepgram Nova-3 with speaker diarization                               | Only when the clinician clicks "Improve with AI"; 1 per session, never in demo mode | Our Worker → Workers AI                         |
| **Edited** | Clinician typing, or an applied PII scrub                              | On commit in the Transcript panel, or "Apply" in the scrub modal                    | None                                            |

## Data fields

| `Session` field         | Notes                                                                                                        |
| ----------------------- | ------------------------------------------------------------------------------------------------------------ |
| `t1Transcript?`         | Join of the clips' live text. Never blocks a higher tier                                                     |
| `t2Transcript?`         | Never touched by T3, so "Revert to Draft" stays possible                                                     |
| `t3Transcript?`         | Cloud result                                                                                                 |
| `transcript?`           | The machine baseline: a copy of the active machine tier's text                                               |
| `editedTranscript?`     | Overlay on the baseline. The effective text everywhere is `editedTranscript` if non-blank, else `transcript` |
| `activeTranscriptTier?` | `'t1'` / `'t2'` / `'t3'` / `'edited'`                                                                        |

`SessionClip.t1Transcript` holds each clip's live text while recording. The other per-clip transcript fields (`t2Transcript`, `t3Transcript`, `transcriptChunks`) are legacy: T2 and T3 write at session level only.

**After Finalize only one copy remains.** `compactSession` keeps the effective text in `transcript` and drops every tier, the edit overlay and the clip copies, because all clinical data shares one localStorage budget. Re-open runs `thawSession`, which re-freezes that copy as T2 (or T3). See [workflows.md — Finalization](workflows.md#finalization).

## Write paths

`useTranscript` owns the Transcript. All three machine tiers report their text to its `land`, and `landTier` in `src/services/transcript/transcript.ts` returns one patch that sets the baseline, freezes the tier's own field and replaces older edits, or `null` when the result must be dropped ([rules](invariants.md#machine-tier-promotion-order)). `writeTranscript` then updates the Session and the on-screen copy together.

### T1 — live preview

`createLiveTranscriber` (`src/services/transcript/liveTranscriber.ts`), fed by `useCapturePhase`:

- `useRecorder` emits a chunk every 5 s. One local transcription runs at a time; the newest waiting chunk wins and the one it displaces is dropped (a leaky bucket). T1 can therefore have gaps. It is a preview, and T2 replaces it.
- Each result is saved to `clip.t1Transcript`, so a crash loses only the chunk in flight.
- `flush()` runs on pause and finish. Set `recorder.onChunk.current = null` first.

With `settings.session.webSpeechEnabled` on (default off), `useWebSpeechTranscript` writes `clip.t1Transcript` instead.

### T2 — Local Whisper auto-pass (`useBackgroundTranscription`)

```
merged audio (all clips, silence removed)
  → transcribeWithLocalWhisper
      → split into 2-minute chunks (LOCAL_CHUNK_SEC)
      → Silero VAD per chunk, then Whisper per chunk across the worker pool
      → each worker cuts its chunk at quiet moments into pieces of at most 30 s (splitAtQuiet)
  → land({ tier: 't2', text, audio })   ← puts the kept text in front
```

- Runs once per Capture end, for every provider setting, and again over all clips when another one is added. That result replaces an earlier cloud transcript.
- **Kept text:** when an earlier clip's audio has been purged, its text can't be re-created, so it is put in front of the new result (T3 does the same).
- A result that arrives after Finalize is dropped.
- No speech found is not a failure: the clinician gets a warning and an empty, editable transcript.
- Other errors retry once after 3 s, then the phase becomes `error`. A model that cannot load goes to `error` straight away. `UploadProcessingView` then offers **Retry** and **Go to Notes**.

### T3 — "Improve with AI" (`useTranscriptSource.runT3`)

```
merged audio (rebuilt first if a clip in it has been deleted)
  → speedUpAudio (only if settings.audio.speedUp.enabled; never stored)
  → one POST /api/transcribe for the whole visit
  → land({ tier: 't3', text, audio }), cloudTranscribeCount + 1
```

The count goes up only when text came back, so a failed call does not use the session's one pass. If audio was added while the call ran and T2 already covered it, the cloud text is dropped with a warning, and the pass is still spent.

### Edited

`useTranscript` owns both paths. `edit` changes memory only and `commitEdits` persists; `replaceEdits` (PII scrub, Revert edits) persists at once. Committing an empty field removes the overlay. The scrub modal runs its regex pass locally and loads the NER model only when the clinician asks for the deep scan.

## Revert

- **Revert to Draft** (`revertToLocal`) puts the best local tier (T2, else T1) back as the baseline and clears edits. `t3Transcript` stays stored.
- **Revert edits** (`revertEdits`) clears `editedTranscript`, uncovering the baseline.

## Effect on the prompt

`generate.ts` tells the model that speaker labels are present only when `activeTranscriptTier === 't3'`; every other tier gets the no-diarization note.

## Measuring quality

`npm run eval` plays the recorded fictional visits in `evals/audio/` through the app's own T2 path and PII scrub in headless Chromium, then compares each visit with `evals/baseline.json`. It scores word errors, clinical facts lost by the transcriber or removed by the scrub, and identifiers left after the pattern pass and the deep scan. An identifier the transcriber garbled counts as _misheard_, not as removed.

- One model: `npm run eval -- --project=tiny.en` (also `base.en`, `small.en`). The first run downloads the models.
- A run fails when a fact or identifier that was fine in the baseline is now wrong. Word errors and time are shown but never fail it.
- Accept a new result with `npm run eval -- -u`, and commit the baseline with the change that caused it.
- Transcripts and scrubbed text for each visit are written to `test-results/`.
- Visits are scripted in `evals/visits.json`. `npm run eval:audio` rebuilds every recording with Windows' built-in voices. To use a real voice, replace `evals/audio/<id>.webm` with a reading of the same script; never commit audio of a real patient.
- Not covered: T1, T3, note generation, and visits with more than one clip.
