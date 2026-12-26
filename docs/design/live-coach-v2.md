# Live Coach v2 UI Polish

Status: Implemented

Design note for the in-call Live Coach surface, following `DESIGN.md` ("Live coach").

## Goals

Make the right-edge Live Coach panel faster to scan during a live call without adding clutter, extra cards, or raw color values:

1. **Semantic visual hierarchy on `CueCard`** so Tony can distinguish urgent moments from caution reminders and contextual notes in a single glance.
2. **One-click Copy phrasing** on `CueCard` so Tony can copy a suggested line straight into chat or notes without dismissing the card.
3. **Subtle keyboard hints** (`↵` on Used it, `Esc` on Skip) matching the existing keyboard contract in `DESIGN.md`.
4. **High-density, scannable `CoachContextStrip`** using compact pills, stage chips, and structured meeting recaps with zero motion.
5. **On-demand "Coach now" nudge** inside `LiveCoachPanel` when the coach is active and AI checks are ready.

## Constraints from `DESIGN.md`

- Single source of strings: `src/shared/live-coach/copy.ts`. No em dashes or en dashes anywhere in copy.
- Positioning: never use "what to say" or "ask the coach" wording on any coach surface.
- Type scale: quote stays `font-serif text-[15px]`, citation keeps `title={cue.citation}` and `max-w-[180px] truncate text-[11px]`, no text smaller than `11px`.
- Contrast: all inks and semantic accents meet WCAG AA over the opaque `--color-coach-surface-top` / `--color-coach-surface-bottom` gradient.
- Color tokens: zero raw hex or RGB literals in stylesheets or TSX. Consume only tokens declared in `src/renderer/src/tokens.css` (and `color-mix()` against those tokens).
- Motion: `CoachContextStrip` has zero animation or transition classes. `CueCard` respects `prefers-reduced-motion` for the 20 s hairline.
- Focus and modality: nothing takes focus automatically and nothing is modal.

## 1. Semantic `CueCard` Hierarchy

`CueCard` maps each `CueType` to a `data-cue-tone` attribute so visual emphasis follows urgency while keeping color secondary to the text chip:

| `data-cue-tone` | Cue types | Visual treatment (tokens only) |
|---|---|---|
| `urgent` | `answer`, `objection` | Left edge bar `var(--cl-primary)` (`var(--color-accent-2)` border highlight), chip tinted with `var(--color-accent-soft)` and `var(--color-re-chip-border)`, hairline `var(--cl-primary)`. |
| `caution` | `risk`, `close` | Left edge bar `var(--color-warn)`, chip tinted with `color-mix(in srgb, var(--color-warn) 14%, transparent)` and `var(--color-warn)` text, hairline `var(--color-warn)`. |
| `context` | `next-move`, `action`, `reference`, `context` | Left edge bar `var(--color-cyan)`, chip tinted with `color-mix(in srgb, var(--color-cyan) 12%, transparent)` and border `color-mix(in srgb, var(--color-cyan) 32%, transparent)`, hairline `var(--color-cyan)`. |
| `default` | `pace`, `clarity`, `commitment`, `discovery`, `next`, `recap` | Left edge bar `var(--color-hair-strong)`, chip `var(--color-chip-wash)` with `var(--color-hair)` border, hairline `var(--cl-primary)`. |

## 2. One-Click Copy Phrasing and Keyboard Hints

- **Copy button** (`data-cue-copy`, `aria-label="Copy phrasing"`): sits in the card header row beside the chip and citation (or right-aligned in the top row) so it never competes with the primary Used it / Skip buttons.
- Clicking calls `navigator.clipboard?.writeText(cue.say)`, sets `data-copied="true"`, swaps the `Copy` icon to `Check` with `"Copied"` text for `1500 ms`, and never calls `onDone` or `onNotUseful`.
- Timer cleans up on unmount or when `cue.id` changes.
- **Keyboard hints**: `Used it` displays `<kbd aria-hidden="true" data-cue-kbd>↵</kbd>` and `Skip` displays `<kbd aria-hidden="true" data-cue-kbd>Esc</kbd>` at `11px`. Screen readers continue to rely on the button text and `aria-keyshortcuts="Enter"` / `aria-keyshortcuts="Escape"`.

## 3. High-Density `CoachContextStrip`

All existing attributes (`aria-label="Customer context"`, `data-coach-context`, `data-coach-account`, `data-coach-news`, `data-coach-loading`, `data-coach-empty`) remain intact, with zero motion:

- **Account header**: bold company name (`truncate min-w-0`) paired with a compact count summary (for example `2 people · 1 open deal`) and a subtle hairline divider.
- **People**: inline wrapping pills (`data-coach-person`), each showing the person's name in medium weight and their role in a subtle rounded badge (`truncate` with full `title`).
- **Open deals**: compact rows/cards (`data-coach-deal`) showing the deal name (`truncate`) alongside a distinct stage chip (`shrink-0`).
- **Previous meetings**: structured items (`data-coach-meeting`) with a tabular date pill, concise recap line, and highlighted open follow-ups (`data-coach-followups`).
- **Wins and News**: compact blocks with source (and date) tags at `11px`.

## 4. On-Demand "Coach Now" Trigger

- `LiveCoachPanel` accepts an optional `onNudgeNow?: () => void`.
- `LiveCoachMount` forwards `(coach as { nudgeNow?: () => void }).nudgeNow` when present, remaining backward-compatible when omitted.
- When `state.status === 'on'`, `aiReady === true`, and `onNudgeNow` is provided, `LiveCoachPanel` renders a quiet `"Coach now"` pill button (`data-coach-nudge-now`, `Sparkles` icon) so Tony can request an immediate check at any point in the call.
