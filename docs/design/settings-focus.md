# Settings Focus: Basics First, Advanced on Request

Date: 2026-12-17

Status: Implemented (phase 1)

Spec: `specs/006-settings-focus/` (`audit.md` lists every setting, `DESIGN.md` is the proposal, `plan.md` is what
this phase delivers). This note updates the section list in `settings-sidebar-sections.md`; the frame, header,
footer and scroller described there are unchanged.

## Problem

A tester found too many settings. Three areas confused them: the corporate versus personal licence, the Cloudflare
tokens, and "About you". Twelve sections were listed with equal weight, administrator fields sat next to everyday
choices, and the language choices were split across two sections.

## Design

### Sidebar: Basics, then Advanced

`SettingsSidebar.tsx` replaces the inline rail in `SettingsRoot.tsx` (same `w-[188px]` `.cl-sidebar` frame).

- **Basics** (always listed): Meetings, Language, Privacy, Account.
- **Advanced** (a disclosure button with `aria-expanded`, closed by default, remembered in local storage under
  `metis.settings.advancedOpen`): Appearance, Live assistance, AI Models, Speech & dictation, Connections,
  Intelligence, Shortcuts, About.
- With Advanced closed, the open section and any search match from Advanced stay listed
  (`visibleSettingsTabs`), so a deep link or a search never lands on a hidden section.
- Each group is a vertical `role="tablist"`. Arrow keys, Home and End move across every listed section in order,
  with one roving tab stop. Dimmed rows use `var(--color-ink-3)`, search matches keep the primary inset ring.
- Settings opens on Meetings when no pane was saved (`DEFAULT_SETTINGS_TAB`). Every old tab id still resolves.

### Sections

| Id | Label | Content |
|---|---|---|
| `meetings` | Meetings | "When Métis speaks up", "Listen to", "In meetings" (`AudioTab part="capture"`), then the calendar and meeting cards |
| `language` | Language | Language spoken in your meetings, Write answers in, Write meeting summaries in (with a status line naming the summary language), Live translation (`LanguageSettings.tsx`) |
| `privacy` | Privacy | Unchanged, except the Operator address, legacy secret and "Open Operator" need administrator settings |
| `profile` | Account | Member pass, Métis seat in one sentence with "I have a licence key", Microsoft account, "Your name and profile" |
| `personalize` | Appearance | Appearance, then "Sounds & effects" (`AudioTab part="effects"`) |
| `modes` | Live assistance | Modes and Coach (label only) |
| `ai` | AI Models | Providers, then "Company AI" (`CompanyAiSection.tsx`), Custom instructions (`CustomInstructionsSection.tsx`) when administrator settings are on or one is set |
| `audio` | Speech & dictation | Speech engine, dictation, voice insights, vocabulary (`AudioTab part="engine"`) |
| `connections`, `intelligence`, `shortcuts` | unchanged | "Power & integrations" needs administrator settings |
| `about` | About | About, then "Administrator settings" with one switch |

### Administrator settings

One switch, "Show administrator settings" (About, `AdminSettingsToggle.tsx`), stored under
`metis.settings.showAdmin`. Development builds (`import.meta.env.DEV`) always show them and lock the switch.
`AdminSettingsContext` carries the value; its default is `true`, so components rendered alone keep their full
content. With it off, these are hidden: the licence key field, the second licence card under Privacy, the Operator
address, legacy secret and "Open Operator", the Cloudflare gateway card with its account and gateway ids, the
Microsoft app ids ("Change IDs" and the Entra form, replaced by one line when sign-in is not set up), "Power &
integrations", and Custom instructions while they are blank or the built-in default.

The Nova-3 card under Speech & dictation keeps its own account id and gateway id fields for everyone, because Nova
cloud speech needs them where the engine is chosen; that section is already under Advanced.

### Copy

- Member pass: "Not activated" instead of "Personal" when nothing is activated; the back reads "No organisation seat
  is active on this device."
- Company AI, for everyone: one status sentence (connected, removed with Restore, not connected, not in use).
- Cloudflare card, administrators: no "Nothing to paste"; says only Nova-3 cloud speech uses the ids.
- Profile: "Your name" with a visible line on where it shows, then a closed "Sales and interview profile" fold
  with visible labels. A line says only Sales, Cold call, Interview and custom meeting types read it, and that
  meeting summaries never do (matches `profileTail` in `src/main/personas.ts`).
- The shortcut failure toast now names "Shortcuts → Keyboard shortcuts", where its button already opens.

### Shortcut recorder

A combination that would take something away from other programs is not saved: Shift with a key that types, one
modifier with a usual editing or window key, Alt+F4, Cmd+Space, and on macOS Command with Q, alone or with Shift.
The recorder stays open and says what to add, or to choose another key, in the same line that names a collision.

### Microphone list

The app gets device names only while it holds a capture. The list is read again while the level meter holds the
microphone, and before "Show device names" gives its capture back.

### Screen capture check

The second check is an on-device read. The card, the button ("Check again on this device") and the result say so,
and the quoted words are the ones on the screen.

### Auto-delete window

"Delete Meetings" in the confirm starts the clean-up at once; the launch and six-hour sweeps stay.

### Company locks

A locked switch, picker or field carries the "Managed by your organization" chip at the control, not only the pill in
the header. This covers the switches, the profile, custom instructions, the microphone, the appearance pickers,
vocabulary corrections, the Cloudflare ids, the Operator address and the coach step of set-up. A picker that is dimmed
because it is saving carries none. Model ids, the own endpoint address and the vault folder are not covered yet.

### Search

Every section, row and switch name and every usual action is a keyword of the page that shows it, with common words for
what exists ("dark", "theme", "audit log"); `settings-tabs.test.ts` reads the names from the pages' source and fails when
one is not found.

### Shortcut recorder

A refusal is about the keys just pressed: the next key clears it, also a key that alone makes no shortcut.

### Erase receipt

Memory outside this device is named only when there can be some: memory server residue only with a memory server
configured, records an organisation keeps only on a computer that is enrolled with one, was removed by one, or holds a
credential to report. The app asks before it erases anything, because the erasure removes that enrolment. When it cannot
tell, the line stays.

The line for what is kept names settings, the profile and CV and the context documents, and the pages (Account, Live
assistance) where the profile, CV and documents are removed, unless the company manages them.

## Tokens and type

Only existing tokens (`var(--cl-*)`, `var(--color-ink-3)`) and the MF-48 sizes (`11px`, `12px`, `13px`). No new
colours, no motion beyond the existing chevron rotation.

## Accessibility

- The Advanced button names its list with `aria-controls` and states `aria-expanded`.
- Language selects are named by their visible titles (`aria-labelledby`) and described by their help line.
- Profile fields have visible `<label>` elements, not placeholders or `sr-only` text.
- The administrator switch is described by its visible help line (`aria-describedby`).

## Deferred

The "Summaries" section of DESIGN.md (meeting type and the transcript-in-review switch together) is not in this
phase.
