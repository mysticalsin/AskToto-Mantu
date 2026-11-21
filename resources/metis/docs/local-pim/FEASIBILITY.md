# Feasibility matrix — local agenda and to-dos

Checked 21 November 2026. Evidence is marked the way the rest of this repo marks it:
OBSERVED in this tree, PROVIDED by the vendor's own page, DERIVED from those pages, UNKNOWN where a
machine still has to be tried. Nothing here was run against a live Outlook or a live Mac.

No route below needs a new npm package or a native module. The ones that are supported are implemented
behind `localPimEnabled`, which defaults to off. See `SPEC.md`.

## Matrix

| OS | App | Versions | Interface | Agenda | To-dos | New dependency | Phase 1 |
|---|---|---|---|---|---|---|---|
| macOS 13 Ventura through macOS 26 | Calendar and Reminders (system) | EventKit. macOS 14 and later distinguish full access from write-only. Write-only cannot be read. | `osascript -l JavaScript` and EventKit. No native module. | Yes, for accounts already in the system Calendar. | Yes, for reminders already in the Reminders store. | No | Implemented. Flag off. |
| macOS | Microsoft To Do | Mac App Store app, current as of 2026 | None. Microsoft documents Exchange Online as the store and the (cloud) Tasks API as the interface. | No | No. The group-container database is not an interface and is not read. | A Graph sign-in would be a new network dependency and is forbidden. | Not implemented. The copy says so. |
| macOS | Legacy Outlook for Mac | Classic dictionary (Outlook 2016 / 2019 / Microsoft 365 legacy, 16.x). Vendor support for the legacy app ends October 2026. | AppleScript via `osascript`: `calendar event` and `task`. The process must already be running. | Yes, for accounts configured in that classic profile. | Yes, classic `task` objects, which are the Exchange tasks To Do syncs when that account is in classic Outlook. | No | Implemented as a second Mac route. Flag off. Transitional. |
| macOS | New Outlook for Mac | The current Outlook for Mac. Roadmap 88537 cancelled August 2026. | No AppleScript. Microsoft's cancellation note says classic behaviors will not be reproduced. | No | No | Graph would be a sign-in. Forbidden. | Reported as `new-outlook`. No read. |
| Windows 10 and 11 | Classic Outlook | 2016, 2019, 2021, and Microsoft 365 classic (`OUTLOOK.EXE`, the `Outlook.Application` ProgID). | Windows PowerShell and the Outlook object model. `GetActiveObject`, so Outlook is not launched. Calendar folder 9, Tasks folder 13 and one level of subfolders. | Yes | Yes. To Do tasks that have synced into Outlook Tasks. | No | Implemented. Flag off. |
| Windows 10 and 11 | New Outlook | `Microsoft.OutlookForWindows` (WebView2). Microsoft's feature comparison, updated through 2026, lists the Outlook Object Model, MAPI, and COM add-ins as not supported. | None. | No | No | Graph or a web add-in would be a sign-in or a new host. Forbidden here. | Reported as `new-outlook`. COM is not called. |
| Windows | Microsoft To Do | Store app `Microsoft.Todos` | None. The `todosqlite.db` cache is not an interface and is not read. | No | No, except the copy that classic Outlook already shows in Tasks. | Graph. Forbidden. | Not implemented. |
| Linux | any | — | None of the interfaces above exist. | No | No | — | `unsupported`. No process. |

## What a to-do from Microsoft To Do can ride on

PROVIDED. Microsoft's own support pages say To Do stores tasks in Exchange Online and that the same
tasks show in Outlook Tasks when both apps use the same account. They also say To Do does not show
every Outlook task field (start and end, percent complete, categories, and so on). The reverse is the
constraint that matters here: a task that exists only inside the To Do app, or only in Planner, is not
in the Outlook Tasks folder and is not on this Mac's Reminders list.

DERIVED. On a Mac, an Exchange or Outlook account added in System Settings → Internet Accounts, with
Reminders enabled, can surface those Exchange tasks in the Reminders app. EventKit then sees them.
Apple's deployment guide still lists "keep tasks in the Reminders app up to date" as an Exchange
feature, over EWS on the Mac. That sync is the account's, not ours. We do not sign the account in.

UNKNOWN until tried on Tony's Mac. From October 2026 Apple says those Internet Accounts may stop
syncing if the tenant turns EWS off. Apple's planned replacement is Graph in macOS 27. This phase
does not call either one. EventKit still returns whatever is already stored locally.

## What each script is allowed to do

OBSERVED in `src/main/local-pim/scripts.ts` and pinned by `scripts.test.ts`.

- EventKit read checks `authorizationStatusForEntityType` and, only when status is full, runs
  `predicateForEventsWithStartDateEndDateCalendars` and `fetchRemindersMatchingPredicateCompletion`.
  It does not call `requestFullAccess` or `requestAccessToEntityType`.
- The access script is a different constant. It calls `requestFullAccessToEventsWithCompletion` and
  `requestFullAccessToRemindersWithCompletion`. It does not fetch events or reminders. The reader never
  invokes it. `requestLocalPimAccess` invokes it only after `confirmed: true`, and only on macOS.
- The Mac Outlook probe asks Launch Services for the application path. It does not `tell` Outlook, so
  it does not launch it. The read script checks `exists process "Microsoft Outlook"` before any `tell`.
  Inside that tell, the only verbs are `get`, `count`, and `properties` (`MAC_OUTLOOK_VERB_ALLOWLIST`).
  `make`, `set`, `delete`, `save`, and `send` fail `scripts-readonly.test.ts`. The script is a fixed
  literal. Titles are not interpolated into it. Zeus's matrix (PR 163) is right that this dictionary
  can create tasks; this reader does not use those verbs. EventKit remains the route that was verified
  as read-only by that matrix. This AppleScript path is constrained, and it has still not been run on a Mac.
- The Windows probe uses `GetTypeFromProgID('Outlook.Application')` and `Get-AppxPackage` for
  `Microsoft.OutlookForWindows`. Neither reads a mailbox. The read uses `GetActiveObject` and
  `GetDefaultFolder(9)` / `GetDefaultFolder(13)`, then property reads only (`Subject`, `Start`, `End`,
  `AllDayEvent`, `Location`, `Complete`, `DueDate`, `Name`, `Items`, `Folders`). It does not call
  `Save`, `Send`, `Delete`, or `Move`, and it does not assign an Outlook property. It does not use
  `New-Object -ComObject`, which would launch Outlook. It does not read a message body.
- Every process is `execFile` with `shell: false` and a fixed executable: `/usr/bin/osascript`, or
  `System32\WindowsPowerShell\v1.0\powershell.exe`. There is no `ExecutionPolicy Bypass`.

## Explicitly rejected

| Idea | Why it is out |
|---|---|
| Microsoft Graph or Entra | The ask is to avoid that sign-in. It is also a network dependency and would send the items off the machine. |
| Reading `todosqlite.db`, `userdatabase.db`, group containers, `.olk` files, or Outlook caches | Not a supported interface. Those files hold more than the field list, and they can hold tokens. |
| Keychain or Credential Manager | Not needed for a local read, and out of bounds. |
| A native EventKit helper or a new npm binding | The existing Apple Calendar helper is a different feature (creating one event). This phase stays on `osascript`, which needs no new dependency. |
| UI automation of the new Outlook | Not a supported interface, and it would read whatever is on screen, including mail. |
| Launching Outlook so the read can proceed | The not-running state tells the person to open it. |

## Dependency decision

The supported routes use programs that ship with the operating system (`/usr/bin/osascript`, Windows
PowerShell) and interfaces the vendor or the OS already documents (EventKit, the classic Outlook
AppleScript dictionary, the classic Outlook object model). No `DEPENDENCY-ASK.md`. If a later phase
wants the new Outlook or the To Do app itself, that phase has to stop and ask, because the only
supported interface left is Graph.
