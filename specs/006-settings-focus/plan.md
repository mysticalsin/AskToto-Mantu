# 006 Settings focus: plan for the first pull request

- **Date:** 2026-12-16
- **Branch:** `feat/settings-focus`, cut from `github/main` at `72ba3d0c3`
- **Inputs:** [`DESIGN.md`](DESIGN.md) (proposal), [`audit.md`](audit.md) (evidence)
- **Go-ahead:** Tony, relayed on 2026-12-16: "keep going and fixing the issues on the complete version and Ux UI and
  seetings issues". The requested scope: a basics-first default view, an "Advanced" group, admin and developer items
  hidden unless switched on, and plainer words for the licence, the Cloudflare ids and "About you".

## What this pull request delivers

DESIGN.md phase 1 (words and visibility) plus the sidebar part of phase 2. Controls are regrouped at the level of
whole cards, not one control at a time; the per-control moves and merges stay for later pull requests.

| # | Change | Files |
|---|---|---|
| 1 | Sidebar in two groups. **Basics**, always shown: Meetings, Language, Privacy, Account. **Advanced**, collapsed by default, remembers its state; while collapsed it still lists the open section and any search match from it: Appearance, Live assistance, AI Models, Speech & dictation, Connections, Intelligence, Shortcuts, About. Settings opens on Meetings when no pane was saved. Every old tab id still resolves. | `settings-tabs.ts`, new `SettingsSidebar.tsx`, `SettingsRoot.tsx` |
| 2 | New **Language** section: language spoken in meetings, language for answers, language for summaries with a visible line saying which language the summary will use, and live translation. Moved from General and Speech & Audio. | new `LanguageSettings.tsx`, new `language-copy.ts`, `AudioTab.tsx`, `SettingsRoot.tsx` |
| 3 | **Meetings** shows what is recorded first ("Listen to", microphone, "In meetings"), then the calendar and meeting cards. **Speech & dictation** keeps the engine, dictation and vocabulary. Sounds and the rainbow ring move to **Appearance**. | `AudioTab.tsx` (`part` prop), `SettingsRoot.tsx` |
| 4 | One switch, "Show administrator settings", in About. On in development builds. When off, these are hidden: the licence key field and the duplicate licence card, the Operator address, legacy secret and "Open Operator", the Cloudflare gateway card and its account and gateway ids, Microsoft app ids, "Power & integrations" (local AI tools and webhooks), and Custom instructions (still shown when one is set). | new `settings-visibility.ts`, `AdminSettingsToggle.tsx`, call sites |
| 5 | **Licence**: Account shows the seat status in one sentence and an "I have a licence key" button instead of a key field. The member pass says "Not activated" instead of "Personal" when no licence exists. | `OperatorLicenseCard.tsx`, `IdentityCard.tsx` |
| 6 | **Cloudflare**: AI Models shows a "Company AI" status with Restore for everyone; the gateway card with the ids is administrator-only, and its help no longer says "Nothing to paste" above two fields. | new `CompanyAiSection.tsx`, `AiSection.tsx` |
| 7 | **About you** becomes "Your name" (shown in transcripts) plus a closed "Sales and interview profile" fold that says which meeting types read it and that summaries never do. Fields get visible labels. | `ProfileEditor.tsx`, `SettingsRoot.tsx` |

## Decisions taken while building (record for Tony)

- **One administrator switch instead of two levels.** DESIGN.md section 3.1 proposed an Organisation level shown
  automatically when settings are managed or an Operator address exists. In release builds the Operator enrolment
  token is embedded, so every enrolled user would match and the admin plumbing would come back for everyone. One
  switch (on in development builds) is simpler and keeps the default view clean. Managed settings keep their chip
  where they are.
- **Summaries section deferred.** The meeting type and the transcript-in-review switch stay where they are in this
  pull request; the Language section shows which language summaries use.
- **Custom instructions** move from General to AI Models and are administrator-only unless one is already set (text
  other than blank or the built-in default, as `hasCustomInstructions` decides), so an existing instruction never
  becomes invisible.
- **Advanced lists, it does not open.** With the group collapsed, the open section and search matches from it are
  still listed, so the group keeps the state the person chose and nothing selected disappears.
- **Shortcut toast copy.** Renaming General to Appearance broke the toast's "General → Keyboard shortcuts". Its
  button already opens the Shortcuts tab, so the copy now says "Shortcuts → Keyboard shortcuts".
- **Microsoft sign-in without administrator settings.** When sign-in is not set up, Meetings shows one line saying
  IT sets it up, instead of the app id form.

## Station evidence (AGENTS.md section 7)

| Station | Plan |
|---|---|
| branch | `feat/settings-focus` from `72ba3d0c3` |
| ticket | No tracker id given in the go-ahead; the PR asks Tony for one |
| fail-first | Tests committed alone first, then the code |
| tests | CI only (D-28) |
| gates | `npx tsc --noEmit -p tsconfig.{node,web,tests}.json` locally; Biome, architecture and the rest in CI |
| review | An independent reviewer reads the diff before the final push |
| push, PR | Push to `github`, draft PR to `main`; Tony merges |

## Acceptance (subset of DESIGN.md section 11 for this pull request)

- AC-1 (adapted): with no saved pane, a release build opens on Meetings; the sidebar lists Meetings, Language,
  Privacy, Account and a closed Advanced group.
- AC-2 (adapted): a search that matches an Advanced section lists it in the sidebar with the group closed, and
  selects it when it is the only match.
- AC-4 (adapted): with the switch off in a release build, no licence key field, Operator address, Cloudflare id or
  Microsoft app id field is rendered, except the Nova-3 ids on Speech & dictation, which Nova needs where it is chosen.
- AC-5: every old tab id resolves to a section.
- AC-7: no stored setting changes.
- AC-8: with no licence, the pass says "Not activated" and Account shows no key field until asked.
- AC-10: with both language selects on their defaults, the summary line says summaries follow the language spoken in
  the meeting.
