# Feature Specification: One-click email recap

**Feature**: `005-one-click-email-recap` | **Created**: 2026-12-16 | **Status**: Draft

## Problem

A tester who used Métis on several meetings asked for one thing after the summary: send the summary and the open
actions by email, with one click that opens Outlook on a ready message so only Send is left. Tony confirmed the
current path is too hidden and does not work:

1. "Email recap" sits inside the Export menu, and it does not open any mail app. It starts an AI follow-up
   draft (`generateFollowup`, `App.tsx`) whose result appears further down the page, in the Follow-up section,
   with no scroll or focus. The real "Open in Mail" button only exists there, after generation.
2. `mail:openDraft` (`connectors-time-ipc.ts`) cuts the body at 1500 characters before URL-encoding, so the
   encoded `mailto:` URL can pass the roughly 2,000-character limit of Windows ShellExecute; `openExternal`
   errors are swallowed and the renderer ignores the result, so a failed open is silent.

## User Scenarios and Testing

### US1: One visible click opens a ready email (P1)

**Acceptance scenarios**

1. **AS1**: Given a meeting with a generated summary on the Review screen, When the user clicks "Email recap"
   in the action row under the summary, Then the default mail app opens a new message whose subject is
   `Recap: <meeting title> (<date>)` and whose body is the summary as plain text with the action items first.
   Nothing is sent.
2. **AS2**: Given the summary is still streaming or there is none, Then "Email recap" is disabled. While the
   summary is being edited it is hidden, like the Export menu.
3. **AS3**: Given the Export menu is open, When the user clicks its "Email recap" item, Then the same email
   opens and the menu closes.
4. **AS4**: The body reflects the summary as displayed, including the user's own edits.

### US2: Long recaps and failures are never silent (P1)

1. **AS1**: The whole `mailto:` URL is at most 1900 characters. When the body must be cut, it is cut at a line
   boundary (never inside a `%XX` escape), the full plain-text recap is copied to the clipboard, the body ends
   with a line saying so, and the Review screen says "The full recap is on your clipboard: paste it into the
   email."
2. **AS2**: When no mail app opens (`openExternal` rejects), the full recap is copied to the clipboard and the
   Review screen says "Couldn't open your mail app. The recap is copied: paste it into a new email."
3. **AS3**: On success the Review screen says "Opened in your mail app." for a few seconds.
4. **AS4**: The body uses CRLF line endings (Outlook on Windows keeps them).

### US3: The AI follow-up stays reachable (P2)

1. **AS1**: Before a follow-up draft exists, the Follow-up section shows a "Draft with AI" button that starts
   the existing AI follow-up (`onGenerateFollowup`). Until now the Export menu item was its only trigger.

## Requirements

- **FR-001** A visible "Email recap" button in `ReviewActionRow`, after Save, with the mail icon.
- **FR-002** The email is built deterministically from the displayed recap markdown (`recapText`): no AI call,
  no network, instant.
- **FR-003** Body: title and date line, then the action items section (heading as written in the recap, so the
  meeting language is kept), then the other sections in their original order. Markdown is turned into readable
  plain text (no `#`, `**`, link syntax; list items keep `- `). Without an action items section the recap keeps
  its order.
- **FR-004** `mail:openDraft` bounds the full URL at 1900 characters (house limit `MAX_MAILTO_URL_CHARS`), cuts
  at a line boundary, awaits `openExternal`, copies the full text to the clipboard when cut or when the open
  fails, and returns `{ opened: boolean; truncated: boolean }`.
- **FR-005** The renderer shows the outcome (US2) in a polite live region under the action row.
- **FR-006** The Export menu item runs the same action and closes the menu.
- **FR-007** "Draft with AI" in the Follow-up section before a draft exists.
- **FR-008** The existing "Open in Mail" of the AI follow-up uses the fixed handler and shows the same outcomes.
- **FR-009** Never send. The user presses Send in the mail app.

## Out of scope

Recipients (participants are names only, no addresses), HTML bodies, attachments, and changes to the Outlook
Graph draft path in the Follow-up section.

## Constraints

- `Review.tsx` is over 800 lines: the architecture ratchet (FF-04) fails CI if it grows. New logic lives in new
  modules; Review.tsx gets no net growth (if it shrinks, lower its baseline count).
- Tests run in CI only (D-28). Locally: typecheck, Biome, `check:architecture`.

## Success criteria

- **SC-001** From a finished summary, one click opens a ready email (was: open Export, click, scroll, find the
  Follow-up section, wait for AI, click Open in Mail).
- **SC-002** No `mailto:` URL over 1900 characters leaves the app.
- **SC-003** Every click ends in a visible outcome: opened, opened with clipboard note, or failed with clipboard.
