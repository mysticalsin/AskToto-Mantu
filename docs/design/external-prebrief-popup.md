# External 10-Minute Pre-Meeting Recap Popup

Status: Implemented

## Purpose

Give users a fast, private, scannable recap ten minutes before an external meeting (with anyone outside Mantu Group, its brands, and the signed-in user's own domain), while firing the standard meeting start alert right when any meeting actually begins (`T = 0`).

This feature respects `DESIGN.md` (overlay tokens, dark glass, no em dashes, no raw hex literals, top-center placement, non-activating reveal, and strict on-device privacy).

## Internal Mantu Group and Official Brand Domains (`mantu.com/brands`)

Meetings where every valid human attendee belongs to one of these canonical lowercase domains (or any subdomain such as `agence.mantu.com`, `valuement.mantu.com`, or `fr.amaris.com`) or the signed-in user's own domain(s) are classified as **internal** and never trigger the 10-minute external pre-brief popup:

- `mantu.com` (Mantu Group, Agence Mantu `agence.mantu.com`, Valuement `valuement.mantu.com`)
- `amaris.com` (Amaris Consulting)
- `littlebigconnection.com` (LittleBig Connection)
- `portalia.fr` (Portalia)
- `elevenvms.com` (Eleven VMS)
- `b-a-w.com` (Business at Work)
- `valuement.com` (Valuement)
- `sollan.com` (Sollan)
- `wemean.com` (WEMEAN)
- `arneo.io` (Arneo)
- `novelab.io` (Novelab)
- `revibe-events.com` (Revibe)

Resource room and automated calendar addresses (such as `*.resource.calendar.google.com`, `*.group.calendar.google.com`, `noreply@*`, `no-reply@*`, `donotreply@*`, and malformed entries) are ignored during external classification.

## Dual-Stage Timeline

| Stage | Window (`msUntil = startMs - now`) | Applies to | Surface |
|---|---|---|---|
| **10-Min External Pre-Brief** | `60_000 < msUntil <= 600_000` (`T - 10 min` down to `T - 1 min`) | External, non-private meetings only | Floating glassmorphic popup (`ExternalPreBriefPopup`) in the overlay + concise OS notification fallback when overlay is hidden |
| **Meeting Start Alert** | `-30_000 <= msUntil <= 10_000` (`T = 0`, plus existing 60 s in-flight late-join grace) | All meetings (internal and external) | OS notification via `showQuietNotification`: title `"Meeting starting now"`. With Auto record off: body `"<subject>. Start recording?"` with **Record** and **Not now**, in place of the plain alert. Otherwise: body `"<subject> is starting now"`, or `"<subject> starts in less than a minute"` when more than 10 s are left |

- Deduplication sets (`preBriefKeys` and `notifiedKeys`) are bounded (`1_000` entries) and cleared on every auth generation change (`bindOwner(gen)`).
- The card "Record this call?" in the app and its notification name the meeting by the same rule: a private or confidential event reads "A private meeting", never its title.
- So do the pre-meeting recap card and its notice. While the screen is reported as shared, all of these read "A meeting"
  in place of the title (no system reports sharing to Métis today). A card already open keeps what it said when it opened.
- So does the line that offers to post the recording notice in a Teams chat: its button reads "A private meeting" with the start time.
- **Start Listen** on this card and **Record** on the "Record this call?" card start listening with that one click.
- Under Settings, Commands, **Return** on "Start listening" clicks that row, so it starts listening like a mouse click.
- The popup automatically dismisses once `startIso` is reached (or after 10 minutes if the timestamp is invalid) so it hands off cleanly to the `T = 0` start alert without overlapping chrome.
- Errors or timeouts in pre-brief context loading never block or crash the notifier tick; the context read is capped at `1_500 ms`.

## Privacy and Confidentiality Guarantees

1. **On-device Brain context only.** `buildExternalPreBrief` reads only local Brain entity files (accounts, people, deals, non-confidential meeting references, and win reasons). Zero external cloud API calls are made during pre-brief generation.
2. **Confidential and private meetings skipped.** Any calendar event marked `isPrivate` or with Graph sensitivity `private` or `confidential` never triggers a pre-brief. Confidential saved meetings (`readConfidentialMeetings`) are excluded from recap context.
3. **Never logged.** Attendee names, email addresses, deal names, and meeting titles are never written to logs or audit trails. Calendar metadata stays in main; `IPC.calendarToday` keeps its minimal renderer shape without `sensitivity` or raw attendee lists.
4. **Quiet mode respected.** OS notification fallbacks go exclusively through `showQuietNotification` and never steal focus (`focus: false`) or auto-start recording.

## Popup UI Contract and Design Tokens

`ExternalPreBriefPopup` renders inside the top-center overlay chrome using existing design tokens from `src/renderer/src/tokens.css` (zero raw hex literals; `scripts/check-color-literals.mjs` exits 0):

- **Surface:** `.glass-strong`, `.fade-up`, `border-[var(--color-hair)]`, `rounded-[var(--radius-lg)]`, `z-[var(--z-popover)]`
- **Typography and ink:** `--color-ink` (title and attendee names), `--color-ink-2` (recap body and follow-ups), `--color-ink-3` (labels and metadata)
- **Accent pill (`Starts in {n} min`):** `--color-accent-soft` fill, `--color-accent-text` text (WCAG AA compliant on dark glass), `--color-hair-strong` border
- **Company badge and attendee chips:** `--color-chip-wash`, `--color-hair-soft` border, `--radius-pill` / `--radius-sm`
- **Deal / Win highlights:** `--color-success-soft` and `--color-success` for reference wins; `--color-accent-soft` and `--color-accent-text` for open deal stage pills
- **Controls and accessibility:**
  - `role="region"` with `aria-label="External meeting recap"`
  - `Escape` key dismisses immediately
  - Explicit `×` dismiss button (`aria-label="Dismiss pre-meeting recap"`), **Open Coach** primary action, and **Dismiss** secondary action
  - Focus ring uses `.focus-ring` (`--color-focus`)
  - No em dashes in any user-facing text
