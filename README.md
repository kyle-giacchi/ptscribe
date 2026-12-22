# PTScribe

> A clinical scribe for physical therapists — record the visit, get a structured note.

![React](https://img.shields.io/badge/React_19-20232A?style=flat&logo=react&logoColor=61DAFB)
![TypeScript](https://img.shields.io/badge/TypeScript-007ACC?style=flat&logo=typescript&logoColor=white)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare_Workers-F38020?style=flat&logo=cloudflare&logoColor=white)
![License](https://img.shields.io/badge/license-AGPL--3.0-blue)

**[Live demo →](https://ptscribe.kgiacchi.workers.dev/)**

---

## What it does

PTs spend 2–3 hours a day on documentation. The leading SaaS scribes charge $1,500–$2,000/yr and store your session data on their servers. PTScribe is the open-source alternative: record the visit, get a structured clinical note, copy it into your EMR. The AI runs through a thin proxy that stores nothing — all recordings and notes stay encrypted on your device.

---

## Screenshots

**My Chart** — daily schedule, pending sign-offs, and audio system status at a glance

![My Chart dashboard](docs/screenshots/today.png)

**Session** — tap to record, upload audio, or skip to a manual note

![Session recording screen](docs/screenshots/session.png)

**Patients** — roster with diagnosis, visit history, progress, and status tracking

![Patient roster](docs/screenshots/patients.png)

**Templates** — built-in note formats by visit type; clone any to customize

![Note templates](docs/screenshots/templates.png)

---

## How it works

| Step                   | Action                                             |
| ---------------------- | -------------------------------------------------- |
| 1. **Start a session** | Select a patient and visit type                    |
| 2. **Record**          | Capture audio during the visit or dictate after    |
| 3. **Transcribe**      | Whisper converts audio to text with speaker labels |
| 4. **Generate**        | The AI drafts a structured clinical note           |
| 5. **Finalize**        | Review, edit, and copy into your EMR               |

---

## Features

- **Patient roster** — track patients, diagnoses, and plans of care
- **Session history** — every visit's audio, transcript, and generated note in one place
- **Customizable templates** — adapt note structure to your clinic's format
- **Exercise library** — per-patient exercise plans you can pull into any note
- **Two transcription paths** — cloud (Deepgram Nova via Cloudflare Workers AI, with speaker diarization) or fully on-device (Whisper, no data leaves the browser)
- **At-rest encryption** — AES-GCM vault, unlocked by passphrase or recovery code, relocked when the tab closes
- **Offline-capable** — clinical data lives in `localStorage` and IndexedDB; once you are signed in and the models are cached, only cloud AI needs a connection
- **Mobile-responsive** — usable on a phone or tablet between visits

---

## Stack

| Layer           | Technology                                                         |
| --------------- | ------------------------------------------------------------------ |
| Frontend        | React 19, TypeScript, Vite, Tailwind CSS 4                         |
| Routing         | React Router 7                                                     |
| Validation      | Zod 4                                                              |
| AI proxy        | Cloudflare Worker — provider credentials never reach the browser   |
| Transcription   | Deepgram Nova-3 (cloud) · Whisper tiny (on-device, via Web Worker) |
| Note generation | Anthropic (default), OpenAI, Google, or your own local server      |
| Storage         | localStorage (app data) · IndexedDB (audio + model cache)          |
| Encryption      | AES-GCM via Web Crypto API                                         |
| Testing         | Vitest · Playwright                                                |

---

## Getting started

### One-time setup

```bash
npm install
cp .dev.vars.example .dev.vars   # worker secrets — fill in ANTHROPIC_API_KEY etc.
cp .env.example .env.development.local   # client build flags (VITE_DEMO_MODE…)
npm run db:migrate               # apply D1 migrations to the LOCAL database
npm run dev:secrets              # seed the local Secrets Store with KEY_ENC_MASTER
```

`dev:secrets` writes a throwaway master key into the local Secrets Store
(`.wrangler/state/`) so BYOK provider-key encryption runs for real locally —
without it `worker/keyCrypto.ts` fails closed and every key save/use returns 5xx.
Run it once per clone; re-running errors because the secret already exists.

> **Never pass `--remote` to a local wrangler command.** Local dev emulates D1,
> KV, R2, and the Secrets Store in `.wrangler/state/`. `--remote` reaches the
> real production resources — including a D1 migration path that can wipe
> registered users (see [docs/invariants.md](docs/invariants.md)).

### Running

Two processes, at the same time.

**Terminal 1 — Cloudflare Worker (port 8787)**

```bash
npm run dev:worker
```

**Terminal 2 — Vite frontend (port 8080)**

```bash
npm run dev
```

Vite proxies all `/api/*` requests to `http://127.0.0.1:8787`, so both must be running for transcription and note generation to work.

### First run: Whisper model download

On first visit to a session the app downloads the Whisper ONNX model (~150 MB) and caches it in IndexedDB. The "Start Recording" button is disabled until the model is ready.

**To skip this on future setups**, seed R2 once after `wrangler dev` is running:

```bash
npx tsx scripts/seed-r2-models.ts
```

---

## Scripts

```bash
npm run dev              # Vite dev server on port 8080
npm run dev:worker       # Cloudflare Worker on port 8787
npm run db:migrate       # Apply D1 migrations locally (never add --remote)
npm run dev:secrets      # Seed the local Secrets Store (run once per clone)
npm run build            # Production build
npm run typecheck        # tsc --noEmit — app + worker
npm run test             # Vitest unit tests
npm run test:e2e         # Playwright E2E tests (UI only — no worker is started)
npm run eval             # Score local transcription and PII removal against the baseline
npm run lint             # ESLint
npm run format           # Prettier write
npm run deploy           # Build + wrangler deploy (see caveat below)
npm run cf:tail          # Tail production Worker logs
```

**Deploys are manual today.** GitHub Actions is disabled at the repo level, so
neither `ci.yml` nor `deploy.yml` runs on push — `npm run deploy` from
`cloudflare-deployment` is the live path. Merge `main` into it
first: a deploy uses that branch's own `wrangler.jsonc`, which can be behind.

---

## Project structure

```
ptscribe/
├── src/
│   ├── components/      # UI components, by area
│   ├── contexts/        # AppDataProvider and one provider per data slice
│   ├── lib/             # Vault, audio recorder, whisper worker
│   ├── pages/           # Route-level pages (Landing, Session, Patients, …)
│   ├── schemas/         # Zod schemas; the types are inferred from them
│   └── services/        # AI clients, data and audio repositories, config sync
├── worker/              # Cloudflare Worker — AI proxy, auth, org management
├── scripts/             # One-off tooling (R2 seeding, etc.)
└── docs/                # Architecture, invariants, ADRs
```

---

## Architecture

PTScribe is a local-first single-page app backed by a stateless Cloudflare Worker proxy. The Worker handles AI calls and auth — it never stores or logs clinical data. All session content lives in the browser.

Key invariants:

- **Single write path** — all mutations flow through slice provider mutators → `DataRepository.save()`
- **Encryption at the repository boundary** — `DataRepository` and `AudioRepository` round-trip every byte through AES-GCM when the vault is unlocked
- **AI calls are proxied** — Whisper and Anthropic are reached via `POST /api/transcribe` and `POST /api/generate`; provider credentials are server-side secrets the browser never sees

See [`docs/architecture.md`](docs/architecture.md) and [`docs/invariants.md`](docs/invariants.md) for the full reference.

---

## Privacy

All patient data is stored locally in your browser. Audio and transcripts leave your device only when you use cloud transcription or cloud note generation. No analytics, no telemetry. The backend database holds accounts, organizations, encrypted API keys and settings, never clinical data.

PHI never touches a server. The Cloudflare Worker is a proxy only.

**PTScribe is not HIPAA-certified.** AI calls are routed through Cloudflare (transcription) and Anthropic (note generation). Before using real patient data, you are responsible for obtaining a BAA with each provider under your own account.

---

## License

[GNU AGPL-3.0](LICENSE). You may run, modify, and self-host PTScribe — including commercially, in your own clinic — for free. If you modify it and offer it to others over a network, you must publish your modifications under the same license.

**Clinics: this means you own it.** Deploy it to your own Cloudflare account with your own API keys, and there is no vendor between you and your data — no BAA with us required, because we never receive your PHI.

A **commercial license** is available for anyone who wants to embed PTScribe in a closed-source product or offer it as a service without the AGPL's source-sharing obligation. To inquire, [open an issue](https://github.com/kyle-giacchi/ptscribe/issues/new?title=Commercial+license+inquiry).

The PTScribe name and logo are trademarks and are not licensed for use by forks.
