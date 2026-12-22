---
name: PTScribe
description: A clinical scribe for physical therapists — calm, precise, and out of the way.
colors:
  clinical-teal: '#0ea5a8'
  clinical-teal-soft: '#e6f7f6'
  clinical-teal-border: '#9fdcdc'
  clinical-teal-fg: '#0a6d70'
  clinical-teal-deep: '#0a6d70'
  clinical-teal-deep-hover: '#08585b'
  outer-backdrop: '#1a2030'
  surface: '#ffffff'
  surface-alt: '#f4f6f9'
  surface-mut: '#fafbfc'
  border: '#e4e8ee'
  border-strong: '#d6dce5'
  text: '#1a2030'
  text-2: '#5a6577'
  text-3: '#647084'
  alert-red: '#dc2942'
  alert-red-soft: '#fdecee'
  alert-red-border: '#f5b8bf'
  alert-red-fg: '#9b1d2e'
  caution-amber: '#c47a09'
  caution-amber-soft: '#fdf3df'
  caution-amber-border: '#f0d495'
  caution-amber-fg: '#7a4c04'
  info-violet: '#6f5acc'
  info-violet-soft: '#eeebfa'
  info-violet-border: '#cfc6ee'
  info-violet-fg: '#4a3aa3'
  neutral-slate: '#7c8699'
  neutral-slate-soft: '#f1f3f7'
  neutral-slate-border: '#dde2ea'
  neutral-slate-fg: '#374055'
  landing-bg: 'oklch(97.5% 0.008 185)'
typography:
  display:
    fontFamily: 'Inter, ui-sans-serif, system-ui, sans-serif'
    fontWeight: 600
    letterSpacing: '-0.02em'
  body:
    fontFamily: "Inter, ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontWeight: 400
  label:
    fontFamily: 'Inter, ui-sans-serif, system-ui, sans-serif'
    fontSize: '11px'
    fontWeight: 600
    letterSpacing: '1.2px'
  mono:
    fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
rounded:
  sm: '4px'
  base: '5px'
  md: '6px'
  lg: '7px'
  xl: '8px'
  2xl: '10px'
  card: '14px'
  entry-card: '20px'
spacing:
  2xs: '4px'
  xs: '6px'
  sm: '8px'
  md: '12px'
  lg: '16px'
  xl: '24px'
  2xl: '32px'
components:
  button-primary:
    backgroundColor: '{colors.clinical-teal-deep}'
    textColor: '#ffffff'
    rounded: '{rounded.xl}'
    padding: '9px 14px'
  button-primary-hover:
    backgroundColor: '{colors.clinical-teal-deep-hover}'
  button-ghost:
    backgroundColor: '{colors.surface}'
    textColor: '{colors.text}'
    rounded: '{rounded.xl}'
    padding: '8px 12px'
  button-danger:
    backgroundColor: '{colors.alert-red}'
    textColor: '#ffffff'
    rounded: '{rounded.xl}'
    padding: '8px 14px'
  button-accent-soft:
    backgroundColor: '{colors.clinical-teal-soft}'
    textColor: '{colors.clinical-teal-fg}'
    rounded: '{rounded.xl}'
    padding: '8px 12px'
  card-surface:
    backgroundColor: '{colors.surface}'
    rounded: '{rounded.card}'
  input-field:
    backgroundColor: '{colors.surface}'
    textColor: '{colors.text}'
    rounded: '{rounded.lg}'
    padding: '8px 12px'
---

# Design System: PTScribe

The one reference for UI design: visual identity, tokens, layout, components and interaction rules. Purpose, brand and personas are in [PRODUCT.md](PRODUCT.md).

**Token values live in `src/index.css`** (`@theme`, plus the dark overrides). The front matter above mirrors the light values; the text below names tokens and says how to use them. When a value changes, update `index.css` and the front matter.

## Overview

**Creative North Star: "The Quiet Clinic"**

PTScribe looks like a calm, well-run clinic room: not a hospital ward, not a consumer wellness app. Surfaces are white and near-silent, and a single clinical teal marks the one thing that matters on a screen. Everything else recedes into a tight neutral scale so the clinician's eye lands on content, not chrome.

It rejects both directions PRODUCT.md warns against: the dense blue-grey form-grid of a legacy EHR, and the pastel, rounded-bubble softness of a consumer health app.

- **Clinical calm.** No neon, no aggressive reds at rest, no urgency theater. Clinicians use this mid-session; the UI must not add stress.
- **One action per moment.** Each screen has one primary action. Secondary controls recede.
- **Dark mode is first-class.** Every design must work in both themes. `SettingsProvider` sets `data-theme="dark"` on `<html>`, and the same token roles take darker values. Use tokens, not literal hex, or the element will not follow the theme.

## Colors

Tokens are named `--color-pt-*`. The unprefixed `--color-*` names are legacy aliases that will be removed; don't use them in new code.

### Accent

| Token                                  | Use                                                                                            |
| -------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `pt-accent`                            | Live and active states, status dots, input focus border. Never behind white text: only 3:1.    |
| `pt-accent-deep`, `-deep-hover`        | Primary button fill, and any other surface that carries white text. Same value in both themes. |
| `pt-accent-soft`, `-border`, and `-fg` | The accent triad: badges, soft buttons. `-fg` is also the focus ring.                          |

### Neutral

| Token                  | Use                                                                                                       |
| ---------------------- | --------------------------------------------------------------------------------------------------------- |
| `pt-bg`                | Dark navy backdrop of the full-screen vault and loading screens. Never inside the app shell.              |
| `pt-landing-bg`        | Light backdrop of the entry pages (Login, Setup, AuthCallback, OrgNew)                                    |
| `pt-surface`           | Cards, panels, header                                                                                     |
| `pt-surface-alt`       | App canvas behind cards                                                                                   |
| `pt-surface-mut`       | List rows, inset content, hover fills                                                                     |
| `pt-border`, `-strong` | Hairline edges; `-strong` only for dividers that must read at a glance. Don't invent border colors.       |
| `pt-text`, `pt-text-2` | Primary text; secondary text and labels                                                                   |
| `pt-text-3`            | Tertiary text: metadata, captions, placeholders, eyebrows. At least 4.5:1 on every surface and soft fill. |
| `pt-overlay`           | Scrim                                                                                                     |

### Semantic

Each hue has a base, `-soft`, `-border` and `-fg` token.

| Situation                               | Token       | Example                                  |
| --------------------------------------- | ----------- | ---------------------------------------- |
| Success, completed, in-progress notices | `pt-accent` | "Transcription ready"                    |
| Caution, staleness, non-critical        | `pt-amber`  | "Session was backgrounded — verify time" |
| Error, failure, destructive action      | `pt-red`    | "Transcription failed"                   |
| Informational, new                      | `pt-violet` | "New" badge, info toast                  |
| Neutral, inactive                       | `pt-slate`  | "Draft"                                  |

### Color rules

- **The One Accent Rule.** Teal is the only loud color for interactive emphasis, on one primary action or live state per screen. If three things are teal, two are wrong. If a screen seems to need a second accent, its hierarchy is unclear.
- **The Triad Rule.** Badges, chips and banners use soft fill + matching border + `-fg` text together, never a bare hue. Solid fills are for primary and danger buttons and for status dots.
- **Red is not a warning.** Cautions are amber.

## Typography

One family, **Inter**, carries everything; hierarchy comes from weight, size and tracking. **JetBrains Mono** is for timers, IDs and code only, never emphasis. Don't add another family.

These eight steps override Tailwind's default `text-*` ramp:

| Class       | Size | Weight | Role                                           |
| ----------- | ---- | ------ | ---------------------------------------------- |
| `text-2xl`  | 28px | 600    | Hero numerals, greeting                        |
| `text-xl`   | 22px | 600    | Page title, with `.font-display`; one per page |
| `text-lg`   | 18px | 600    | Card or section heading; sentence case         |
| `text-md`   | 16px | 400    | Emphasized body, note editor, inputs           |
| `text-base` | 14px | 400    | Default reading size; rows, nav items, buttons |
| `text-sm`   | 13px | 500    | Labels, captions, compact buttons              |
| `text-xs`   | 12px | 400    | Dense metadata, timestamps                     |
| `text-2xs`  | 11px | 600    | Badge counts, uppercase eyebrows               |

- **Never go below 11px.** Clinicians read at arm's length, on their feet. If a layout only fits at 10px, the layout is wrong.
- **Stay on the scale.** In inline styles use `var(--text-*)`; no half-pixel or one-off sizes.
- **Uppercase tracked text is for eyebrows only** (`Eyebrow`, `text-2xs`). On headings, buttons or body text it reads as institutional.
- **Tabular numerals (`.tnum`) on every timer and live count**, so digits don't jitter. `.font-mono` includes them.

## Layout

- **App shell:** `GlobalTopNav` (52px) over a single content column. It is the only persistent chrome; there is no sidebar.
- **Session chrome:** `SessionTopBar` (56px) sits under it on `/sessions/:id` and owns the breadcrumb, Add clip, the audio clips toggle, and Sign & export. Session content has two tabs only: `record` and `review`.
- **Entry pages** center a framed card on `pt-landing-bg`. Keep that treatment out of the app shell, and the shell's out of entry pages.
- **Spacing steps:** 4, 6, 8, 12, 16, 24, 32px. Compact controls use the low end. Cards use 24px (`p-6`), hero cards 32px (`p-8`).
- **Density:** comfortable, not sparse. This is a between-patients tool.

### Responsive defaults

| Breakpoint | Component         | Behavior                                                                           |
| ---------- | ----------------- | ---------------------------------------------------------------------------------- |
| `< 1024px` | `GlobalTopNav`    | Links collapse into a hamburger menu                                               |
| `< 1024px` | `TranscriptPanel` | Starts collapsed on the Review tab; reopens from the `TranscriptCollapsedTab` rail |
| `< 768px`  | `ClipsDrawer`     | Bottom sheet (80vh, safe-area padding) instead of a 380px right-side drawer        |

## Elevation & Depth

**Flat by default.** Background contrast and a 1px border separate a card from the page. Shadow tracks real z-order, never importance.

| Token             | Use                                    |
| ----------------- | -------------------------------------- |
| `--shadow-sm`     | `.card`                                |
| `--shadow-md`     | `.card-hero` (modals included), toasts |
| `--shadow-lg`     | Floating panels                        |
| `--shadow-banner` | The framed card on entry pages only    |

## Shapes

- Controls 7–8px; `.card` 8px; `.card-hero` 10px; `SurfaceCard` 14px; the entry-page card 20px.
- Fully round is for status badges, count pills, avatars and status dots. Buttons and cards are never pills.
- Tailwind's `rounded-*` classes are overridden: `rounded-lg` is 7px, `rounded-xl` 8px, `rounded-2xl` 10px.

## Motion

Motion gives feedback; it never delays the user. Use [`motion/react`](https://motion.dev/) for enter, exit and layout animation, with the `duration` and `ease` presets in `src/lib/motion.ts`. Use CSS transitions for simple state changes (120ms ease-out for hover and focus).

**Honor `prefers-reduced-motion`.** Two global guards do most of it: `<MotionConfig reducedMotion="user">` in `main.tsx`, and a media query in `index.css` that stops CSS animations. Use `useReducedMotion()` for anything they can't reach.

## Components

Reuse what is in `src/components/design/` and `src/components/ui/` before building anything new.

### Buttons

There are two button APIs. Their "ghost" variants differ.

| Look                        | `PtButton` variant | CSS class        |
| --------------------------- | ------------------ | ---------------- |
| Deep teal fill, white text  | `primary`          | `.btn-primary`   |
| Surface fill, 1px border    | `ghost` (default)  | `.btn-secondary` |
| No fill or border           | —                  | `.btn-ghost`     |
| Red fill, white text        | `danger`           | `.btn-danger`    |
| Soft teal fill, teal border | `accent-soft`      | —                |

- CSS variants need the base class: `btn btn-primary`.
- `.btn` and `PtButton` both enforce the 44px touch target. Don't override `.btn`'s type size on standalone actions.
- Compact `.btn` overrides (`py-0.5 text-sm`) are for buttons inside inline banners only.
- `accent-soft` is for teal actions that are not the screen's primary one.

### Cards

- `SurfaceCard`: the default. No shadow or padding unless you pass it; `muted` for inset content, `bordered={false}` for edge-to-edge.
- `.card`: 24px padding, `--shadow-sm`. `.card-hero`: 32px padding, `--shadow-md`, inner top highlight.
- Don't set an inline `border-radius` on a card-like container; use one of these.

### Inputs

Use `Field`, `TextInput` and `Select` from `src/components/ui/Field.tsx`; they apply the `.input` class. Text is 16px, which also stops iOS zooming on focus. Focus shifts the border to teal and shows the global focus ring.

### Status badges and dots

`StatusBadge` pairs a dot with a label. `StatusDot` is a small solid circle that can pulse: an expanding ring for live states, a two-beat heartbeat for active recording. This is the one place motion carries meaning on its own.

### Menus, drawers and modals

- Dismissable surfaces use the shared `useDismissable` hook: Escape and outside click close them. `ClipsDrawer` opts out of outside click.
- Modals use `Modal` from `src/components/ui/`, which makes the background inert, moves focus in, returns it on close, and handles Escape.

### Destructive confirmations

Never use native `confirm()`. Show an inline caution banner; `ConfirmBanner` implements it. The rules are in [invariants.md](docs/invariants.md#destructive-actions-use-inline-confirmation).

### Toasts

Call `toast.success()`, `.error()` or `.warning()` from `sonner`, in hooks or event handlers, never during render. `AppShell` mounts the one `<Toaster>`; don't add a second system.

### Error boundary

`ErrorBoundary` wraps the whole app and shows a reload card. Nest another only where a component needs isolated failure, such as a third-party widget.

## Accessibility

The target is WCAG AA in both themes.

- Text contrast is at least 4.5:1. For small teal text use `pt-accent-fg`, not `pt-accent`.
- Touch targets are at least 44px.
- Every interactive element shows the global `:focus-visible` ring. Never remove `outline` without a replacement.
- Never signal by color alone; pair it with an icon or label.
- In a confirmation, any `autoFocus` goes on the safe choice, never the destructive one.
