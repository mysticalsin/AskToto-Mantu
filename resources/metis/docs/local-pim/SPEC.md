# Local agenda and to-dos (phase 1)

Read-only agenda and to-dos from the Mac or Windows machine Métis is running on, with no Microsoft sign-in.
Tony's ask (t1990u): pull to-dos from Microsoft To Do on his Mac, and the agenda from Outlook on his Mac,
without connecting to Microsoft Entra ID, and do the same for Métis.

"MITSIS" in the spoken ask is this Métis app. It was a voice typo, not a second product.

Phase 2 registers the reader at boot and locks the Outlook scripts to read-only verbs. The live coach
panel is still not mounted. Those files belong to another worker (bc-b379405d).

## What the person gets

Settings → Privacy → **On this computer** → **Local agenda and to-dos**.

The toggle is **off** until the person turns it on. Off means no process is started and nothing is read.
Turning it on records consent. It does not prompt macOS or Outlook by itself.

The mock-up (`docs/local-pim/mockup/index.html`, and the PNGs next to it) shows where the result belongs:

- The next event sits on the top bar, in the prep chip.
- The agenda and the to-dos sit in the right-hand coach panel, under "Before this meeting".

The panel component is `LocalPimPanel`. It is presentational. It is not mounted in `App.tsx` or in the
coach, because those files are out of bounds for this phase.

## Routes

Only operating-system or vendor automation interfaces. No new npm package and no native module.
The choice is recorded in `docs/local-pim/FEASIBILITY.md`.

| Platform | What runs | What it can see |
|---|---|---|
| macOS | `/usr/bin/osascript` JavaScript for Automation, EventKit | Calendars and reminders already in the system stores. Only accounts the person added to macOS. |
| macOS, and only if classic Outlook is installed and already running | `/usr/bin/osascript` AppleScript against the classic Outlook dictionary | Calendar events and tasks in that Outlook profile. |
| Windows, classic Outlook only | `powershell.exe` and `GetActiveObject('Outlook.Application')` | The default Calendar folder (`GetDefaultFolder(9)`) and the Tasks folder (`GetDefaultFolder(13)`), plus one level of task subfolders. |
| Linux, new Outlook, the Microsoft To Do app | nothing | No supported local interface. |

Microsoft To Do has no local API on either operating system. A to-do is visible only when it has already
synced into one of the stores above:

- the macOS Reminders store, for an Exchange or Outlook account the person added in Internet Accounts with Reminders enabled;
- classic Outlook's tasks, on a Mac where the legacy app is still running;
- the Outlook Tasks folder on Windows, which is where Microsoft To Do tasks sync for a mailbox opened in classic Outlook.

The To Do app's own files are not a source. Flagged mail is not a source. Planner tasks are not a source.
Tasks that have not synced into those stores are not visible, and this phase does not go and fetch them.

## Read-only

Scripts are static literals. A title never becomes part of the script. The only values passed on the
command line are a fixed marker and, for EventKit, the start and end of the window as unix seconds
(one hour ago through 36 hours ahead).

The scripts do not create, change, complete, or delete anything. They do not launch Outlook.
Classic Outlook is read only when its process is already running (`exists process` on the Mac,
`GetActiveObject` on Windows). The new Outlook is not asked, because it has no AppleScript dictionary
(Microsoft 365 roadmap 88537, cancelled August 2026) and no COM object model.

A read never calls the access-request script. The only function that can raise the macOS prompt is
`requestLocalPimAccess`, and only when the caller passes `confirmed: true`. The panel shows **Allow
access** only while the system has not asked yet. A denial points the person at System Settings or the
Outlook prompt. Nothing in this module calls `tccutil`, writes the TCC database, or touches the Keychain
or Credential Manager.

## Fields

Kept, and nothing else:

- Agenda: title, start, end, all-day, calendar name, source kind (`exchange`, `local`, `caldav`, `other`), location.
- To-dos: title, due, list name, source kind.

Dropped if a tool returns them: notes, body, attendees, email addresses, steps, tokens, organizer,
attachments. At most 24 events and 40 to-dos. Titles are capped at 180 characters. Control characters
are stripped.

Source kind is the store type, not an account address. The module does not read the account email.

## Privacy (GDPR data minimisation)

The lawful basis for this read is the person's own toggle, left off until they opt in. The meeting
copilot does not need the agenda in order to run.

- **Minimisation.** The field list above is the whole read. Bodies, attendees, and addresses are not collected.
- **Retention.** The reader is stateless. It returns one snapshot and keeps nothing. The snapshot is not
  written to settings, the brain, a log, or disk. When a panel is mounted later, it may hold the snapshot
  in memory until the next read, until the toggle is turned off, or until the panel unmounts.
- **No telemetry of contents.** Logs, if any are added later, may carry the state name and the counts.
  They must not carry titles, locations, or list names. This phase's main-process module does not log.
- **No processor.** The items do not leave the computer. There is no Graph call and no Entra sign-in.
- **Refusal and failure.** A denied permission, a missing app, a timeout, or a thrown runner becomes a
  static message. Partial output from a timed-out process is discarded, so a half-written title is not shown.

## States

The copy lives in `src/shared/local-pim.ts` and is what the panel renders.

| State | When | What the person reads |
|---|---|---|
| off | Toggle is off | Nothing is read until they turn it on in Settings, under Privacy. |
| ready | At least one event or to-do | On this computer only. Not sent anywhere, and not signed in to Microsoft. |
| empty | The stores were readable and the window was empty | Nothing on the agenda, and no open to-dos, for the accounts this computer can see. |
| permission-denied | Calendar, Reminders, Automation, or the Outlook prompt refused | The static sentence only: access was refused, how to allow it themselves, and Métis will not grant access. The denied frame does not show an Allow access button. |
| app-missing | Outlook is not installed on Windows | The new Outlook has no local interface, and neither does Microsoft To Do. |
| new-outlook | Only the new Outlook is installed | Métis will not sign in to Microsoft to reach it. |
| app-not-running | Classic Outlook is installed and not open | Open it. Métis will not launch it. |
| timeout | The read exceeded 8 seconds (probe: 4 seconds) | The read was stopped. Nothing was saved. |
| unsupported | Linux, or any other system | No supported local interface. |
| error | The runner threw, or the output was not the line protocol | The agenda could not be read. Nothing was saved. The thrown message is not shown. |

An Automation refusal (`-1743` or "not authorized") on stderr is `permission-denied`. The stderr text
itself is not copied into the snapshot. The denied mock-up and `LocalPimPanel` both show that static
sentence and no Allow access button once any side has been refused. Allow access is only while every
side is still not determined, and only while the privacy toggle is on. The classic Outlook running
check is Standard Additions (`application "Microsoft Outlook" is running`). It does not tell System
Events, so it does not ask for a second Automation grant.

## Where the code lives

New, all under the 800-line cap:

- `src/shared/local-pim.ts` — states, copy, field list, snapshot schema
- `src/shared/local-pim-settings.ts` — `localPimEnabled`, default `false`
- `src/main/local-pim/` — scripts, parser, reader, process runner, IPC registration
- `src/preload/local-pim.ts` — `window.toto.localPim`
- `src/renderer/src/features/local-pim/LocalPimPanel.tsx` — the panel, not mounted
- `src/renderer/src/features/local-pim/LocalPimSettingsSection.tsx` — the toggle
- `src/main/local-pim/fixtures/` — synthetic stdout only

### Shared files this phase touched

| File | Why |
|---|---|
| `src/shared/voice-settings-composition.ts` | Spreads the new setting into the schema so `src/shared/ipc.ts` (2130 lines) does not grow. |
| `src/shared/settings-registry.ts` | Registers the feature module, and treats "pim" as an acronym in the generated label. |
| `src/preload/feature-apis.ts` | Adds the preload bridge. `src/preload/index.ts` is 795 lines and was left alone. |
| `src/renderer/src/features/settings/SensitiveDataSection.tsx` | Mounts the toggle under Privacy. `SettingsRoot.tsx` is 961 lines and was left alone. |
| `tsconfig.web.json` | The web project lists preload files one by one. `local-pim.ts` had to be named or the project would not typecheck. |
| `src/main/lifecycle/owner-session-wiring.ts` | Phase 2. `registerIpc` already calls this registrar, so the local PIM handlers are installed at boot without adding a line to `index.ts`. |

### Not touched, on purpose

- `src/main/index.ts` (still 9683 lines). `registerIpc` already calls `createOwnerSessionWiring`.
  That registrar calls `registerLocalPimIpc`. The toggle still defaults off, so boot installs the
  handlers and does not start a read. A timeout, a refusal, or a missing app still returns the static
  message and drops any partial titles.
- `src/shared/ipc.ts`, `SettingsRoot.tsx`, `CalendarTab.tsx` (that tab is the Entra calendar sign-in).
- Coach panel files, onboarding and auth, speech and consent, and the quit/flush path.
- No app database, cache, SQLite file, `.olk` file, group container, or session file.
- No Graph, no Entra, no token, no Keychain, no Credential Manager.

## Tests

`src/main/local-pim/*.test.ts`, `src/shared/local-pim.test.ts`, `src/preload/local-pim.test.ts`,
and the two renderer tests. They feed the synthetic fixtures through an injected runner. They do not
start `osascript` or PowerShell. The first commit on this branch is the red run (stubs that leak and
start a process). The implementation commit is the green run.

`npx tsc --noEmit -p tsconfig.node.json` and `npx tsc --noEmit -p tsconfig.web.json` both pass.
The scripts were not executed on a Mac or on a Windows machine with Outlook installed. That check is
still open.

## Open questions

1. When the coach files are free to edit, confirm the slot: next event on the top bar, lists in the right panel, as the mock-up shows.
2. On a Mac, does the EventKit prompt name Métis or `osascript`? The copy tells the person to allow whichever name macOS shows. Someone has to watch the prompt once.
3. The JXA EventKit script and the classic Outlook AppleScript need one run on a Mac with a fixture account before anyone calls them verified. The AppleScript is limited to get, count, and properties.
4. From October 2026, Exchange Online may stop serving EWS to Apple's Internet Accounts until an admin allow-lists Apple, or until macOS 27 moves those accounts to Graph. This phase does not call EWS or Graph. EventKit can only show what is already on the Mac.
5. Legacy Outlook for Mac reaches end of support in October 2026. The AppleScript route is transitional. New Outlook will not grow a dictionary (roadmap 88537, cancelled).
6. Flagged mail stays out. Say if a later phase should show it. It is mail, so it needs its own field decision.
7. Extra To Do lists on Windows are read only as immediate subfolders of the Tasks folder. Some lists may not appear there. A classic-Outlook mailbox has to confirm the mapping.
