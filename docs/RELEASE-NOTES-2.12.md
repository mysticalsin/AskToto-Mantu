# Métis 2.12 release notes

2.12 hardens the meeting copilot that already ships: saving, recovering and owning meetings is more reliable, and
the Mac permission and Settings experience follows Apple's Human Interface Guidelines.

## Meetings
- Cloud-speech meetings save and autosave again. A trusted speech-metadata policy is installed at startup, with an
  inline fallback when the speech worker is unavailable (Settings key `meetingSpeechWorker`, on by default).
- A live meeting journal records each final line, cloud or on-device, as it arrives, encrypted on disk. After a crash, the
  next launch adds any lines the last autosave missed, or recovers the meeting from the journal when no draft exists.
  Journals are removed after a verified save, on discard, and after 14 days (at most 10 kept). Settings key
  `liveMeetingJournal`, on by default.
- Speech uses the cloud by default. After install, Métis downloads an on-device backup (Parakeet, about 670 MB) in the
  background, checks every file against a pinned checksum before use, and switches a meeting to it if cloud speech
  isn't available. A meeting recovered after a crash from its autosave draft keeps its speech route; one recovered from
  the journal alone does not record which speech route it used.
- Restarting after an interrupted save no longer resumes into a different meeting with the same file name, and a
  draft whose saved copy cannot be verified is kept instead of deleted.

## Sessions and desktop commands
- Owner sessions end at sign-out, account changes, sleep, screen lock, quit and when a window's page is replaced.
- Confirmed desktop commands run as durable tasks: an action interrupted by a crash is reported as uncertain and is
  never repeated automatically.

## Mac permissions and Settings
- Métis asks for the microphone and Screen Recording only when you choose Continue on the row that needs it, and
  Settings → Audio no longer opens the microphone until access is granted ("Test Microphone").
- Purpose strings explain each request in one sentence, including Apple Events for desktop commands.
- Command-Comma opens Settings, which reopens on the last pane you used.
- Confirmation sheets put focus on the right button, Return confirms, Escape cancels. Signing out of Outlook,
  disconnecting Dust, removing a key, repairing Screen Recording and shortening retention (with the number of
  meetings it would delete) now ask first.
- Invalid endpoints and unwritable meeting folders are reported next to the field instead of failing silently;
  Launch at Login shows what macOS actually allows.

## Reliability
- Optional speech components report a full disk as a disk error and keep the previous working version.
- Security updates for bundled dependencies (MCP SDK 1.32.1 and others).

## Availability
Every 2.12 capability has one disposition in [`docs/release-2.12/dispositions.json`](release-2.12/dispositions.json):
Available, Preview (off), Not in 2.12 (with a reason), or Pending qualification while its exact-artifact checks are
still to run. A `Not run:` line marks a check that needs hardware or an account and has not been run.

<!-- availability:begin -->
| Capability | Availability | Notes |
| --- | --- | --- |
| CAP-01 Release baseline and integration reconciliation | Available |  |
| CAP-02 Trusted session context and output freshness | Available |  |
| CAP-03 Canonical transcript ledger and correction propagation | Available |  |
| CAP-04 Licensed cloud speech and provider identity | Pending qualification | Needs a licensed cloud-speech session on staging. |
| CAP-05 Meeting capture resilience and per-source readiness | Pending qualification | On by default; the recovery logic is tested, but real devices are not. Unblock: on an installed macOS build, run the stress scenario (start and stop spam, a forced quit mid-meeting), then the physical checklist: built-in and USB microphones, system audio, a Bluetooth headset removed mid-meeting, and sleep and wake mid-meeting. Each source must show its own state, and capture must resume or stop with a named reason. With the on-device backup ready, a cloud-speech meeting that loses cloud speech continues on on-device speech and marks the switch; that is tested in code only. A meeting recovered after a crash from its autosave draft keeps its speech route (tested in code); a meeting recovered from the journal alone after a real relaunch still does not record which speech route it used. |
| CAP-06 Meeting durability and saved-meeting integrity | Available | The live journal records both cloud-speech and on-device final lines as they arrive, and the next launch merges them back or promotes a journal of on-device lines with no draft into a Recovered meeting; both are tested in code, including simulated relaunches. The 60-second draft autosave remains the other safety net. |
| CAP-07 Notes, recap, structured decisions, follow-up drafts | Available | Recaps and follow-up drafts need a configured AI provider; Outlook drafts need a signed-in Outlook account. |
| CAP-08 Multilingual meetings and translation | Preview (off) | Live translation is off by default. Turn it on with Live translation in Settings, Speech. Question detection in English, French, Portuguese (Brazil) and Spanish is on. |
| CAP-09 Live copilot intervention | Not in 2.12 | The classifier-driven intervention gate is disabled in 2.12 and has no setting. Live answers follow the existing Auto-answer rules. Unblock: Choose the intervention classifier provider and supply a labelled evaluation set. |
| CAP-10 Screen context authorization and lifecycle | Available |  |
| CAP-11 Overlay surface, placement, loader and transitions | Available |  |
| CAP-12 Permissions and the guided grant helper (macOS and Windows) | Pending qualification | The guided helper covers Microphone and Screen Recording; Accessibility and Automation open System Settings directly. Unblock: on a fresh macOS user account with an installed build, deny and then grant Microphone and Screen Recording from onboarding and from Settings, Permissions. Each row must show the real state and open the right System Settings pane, and Screen Recording must work after the relaunch. Repeat Microphone on an installed Windows build. |
| CAP-13 Onboarding, teaching and role interview | Available |  |
| CAP-14 Settings, settings registry and config migrations | Available |  |
| CAP-15 Hold-to-talk gestures and voice turn | Preview (off) | Off by default in release builds. Turn it on with Use voice actions in Settings. |
| CAP-16 Voice actions: intent, catalog, confirmation, readback | Preview (off) | Off by default in release builds. Turn it on with Use voice actions in Settings. |
| CAP-17 "Hey Métis" wake word | Not in 2.12 | Off by default. The wake-word accuracy and CPU gate has not passed. |
| CAP-18 Spoken replies and continuous conversation | Preview (off) | Off by default in release builds. Spoken replies are off until chosen, and continuous conversation is a separate opt-in. |
| CAP-19 Interactive voice robustness and model routing | Available | Model routing applies to every question. Device-loss recovery inside a voice turn ships with voice actions, which are a preview. |
| CAP-20 Dictation sessions and target-bound insertion | Pending qualification | Off by default in release builds. Unblock: run an installed Windows build and insert dictated text into other apps with Accessibility granted. |
| CAP-21 Dictation quality, cleanup, drafting, dictionary, recovery | Preview (off) | Off by default in release builds until its hardware checks pass. |
| CAP-22 Durable tasks, grants, queues, steering | Preview (off) | Confirmed spoken desktop commands run as durable tasks and can be stopped from their task card. Voice actions are off by default in release builds; turn them on with Use voice actions in Settings. Standing grants and task steering have no entry point in 2.12. |
| CAP-23 Scoped external handoff | Pending qualification | The receiver is on and only creates a note after confirmation. No app sends handoff links yet. Unblock: on an installed macOS build, open a handoff link for a note from another app. The card must say another app asks Métis to create a note, Confirm must create it, and opening the same link again must be refused. |
| CAP-24 Native computer control | Not in 2.12 | Native computer control has no production caller in 2.12, so it is not wired. |
| CAP-25 Visual marks, annotations and walkthroughs | Not in 2.12 | Visual marks and walkthroughs have no release trigger in 2.12. They run only in internal QA builds. |
| CAP-26 Persistent assistants and conversations | Preview (off) | Saving conversations is off by default. Turn it on with Carry context into follow-up questions in Settings. Assistants are created from the onboarding role interview; continuous voice conversation is a separate opt-in. |
| CAP-27 Home workspace, notch peek and indicators | Available | The notch peek shows Home shortcuts when Overlay chrome is set to Island. |
| CAP-28 Artifacts, attachments, previews and export | Pending qualification | The first artifact producer is built: an answer's saved note becomes that turn's artifact chip, tested in code (registration, preview and copy, error and no-owner cases). No other producer exists yet. Unblock: on an installed build, save an answer's note, then open, preview and drag the artifact from its chip. |
| CAP-29 Memory and enterprise knowledge | Pending qualification | Unblock: deploy the server memory service, then on an installed build correct a memory, delete it, and confirm both survive a relaunch. |
| CAP-30 Account-aware connectors and governed MCP | Pending qualification | Ask can search the read-only tools you opt in for Ask on a custom MCP server, sending only the question you type (never meeting content), and Settings can connect and disconnect Microsoft 365, which Ask does not use in this version. Microsoft 365 is off by default: an administrator turns it on in the managed config, and it needs an Entra app registration per organisation. A custom server can also be given a short-lived Entra token for a single resource scope the administrator lists, minted per call from the signed-in session account only. Tested in code against local fakes. Custom MCP is off until an administrator lists servers. Unblock: a controlled Microsoft 365 test tenant and an installed Windows build. |
| CAP-31 Routines | Available | Reminder routines run while Métis is open. Suggestion and scheduled-task routines say they are not supported yet. |
| CAP-32 Read-only suggestions and quiet mode | Preview (off) | Off by default. No source is read for suggestions until the owner turns them on in Settings. |
| CAP-33 Entitlements, meters and usage ledger | Pending qualification | Meters and the usage ledger live in the Operator; the desktop only shows them. Unblock: apply the Operator database migration to the deployed Operator, set a daily token budget for an enrolled seat, then confirm the meter appears in Settings and the nightly usage reconcile succeeds. |
| CAP-34 Operator zero-config and team admin | Pending qualification | Unblock: apply the Operator database migration to a deployed Operator and complete an SSO sign-in. |
| CAP-35 Privacy, data rights, credentials and diagnostics | Pending qualification | Unblock: a live consent check. The Operator speech relay disclosure and custom MCP erasure findings are closed. The disclosure copy now names the real Erase route (Settings › Meetings › Your data) and the host the on-device speech backup downloads from, tested in code. |
| CAP-36 Teams auto-join | Not in 2.12 | Needs a Teams tenant and an app registration. Unblock: Provide a Teams test tenant and app registration, and record the auto-join decision. |
| CAP-37 Lean core and optional components | Pending qualification | Lean installs use cloud speech by default. The on-device Parakeet backup downloads automatically after install, pinned and checksummed, and is used only after it passes a self-test. Unblock: on a fresh installed lean build, complete a cloud-speech meeting through an enrolled Operator, watch the backup reach Ready over a real network, then remove an optional component. |
| CAP-38 Updates, rollback, single instance, platform support | Pending qualification | Unblock: installed Windows runs of update, rollback and single instance. |
| CAP-39 Performance, accessibility and quality budgets | Pending qualification | Unblock: reference-hardware measurements. Idle CPU is above its proposed budget. |
| CAP-40 Release qualification, disposition and audit | Pending qualification | Stays pending until the installed-build qualification run records its result. This blocks the release by design. |
| CAP-41 Meeting note-taker (a bot that takes notes for opted-in participants) | Pending qualification | Built and tested in code against local fakes only: the Operator's claim, lease, bot and seat routes, sealed storage, notes delivery to a private inbox, retention, data rights, and content-free counters (counts and reasons, never meeting text or addresses). Only a fake provider exists: there are no real Google Meet, Microsoft Teams or Zoom adapters, no bot hosting, and no production mail sender, so the bot cannot join a real meeting and notes cannot be e-mailed. The desktop side is off by default (meetingParticipantOptIn) and is not in the app yet: there is no opt-in switch, no "a bot is taking notes" indicator and no live panel. No data-residency promise is made: the region is recorded per meeting but the Operator uses one database. Unblock: real provider adapters and bot hosting, a mail sender, the app screens, a deployed Operator database migration, and test accounts for each meeting provider. |
| NB-01 Approved mode skills | Available |  |
| NB-02 Team skill sharing | Not in 2.12 | Not in 2.12. |
| NB-03 Application teaching packs | Not in 2.12 | Walkthroughs fall back safely without packs. |
| NB-04 Typed questions never capture the screen | Available |  |
| NB-05 Voice memory | Not in 2.12 | Follows the memory capability. |
| NB-06 In-app purchase and commerce | Not in 2.12 | Billing provider not chosen. Unblock: Choose the billing provider. |
| NB-07 Native Swift client | Not in 2.12 | Deferred after 2.12. |
| NB-08 Public meeting projection | Not in 2.12 | Planned for 2.13. |

- Not run: CAP-04 Licensed cloud-speech session on staging
- Not run: CAP-05 Physical microphone, system audio, Bluetooth and sleep checklist on a Mac
- Not run: CAP-05 With the on-device backup ready, disconnect the network mid-meeting: the meeting continues on on-device speech and marks the switch
- Not run: CAP-06 Forced quit during a meeting and during save on an installed build, with cloud speech and with on-device speech
- Not run: CAP-08 Accuracy on consented multilingual meeting recordings
- Not run: CAP-10 Screen Recording revoke and grant on a Mac
- Not run: CAP-11 Display scaling and sleep on real displays
- Not run: CAP-12 Permission grant checklist on an installed build
- Not run: CAP-13 First-run onboarding on a fresh installed build
- Not run: CAP-14 Installed Settings scenario: shortcut, no microphone request, setting kept after relaunch
- Not run: CAP-15 Physical key chord check
- Not run: CAP-16 Real Notes and Photo Booth actions
- Not run: CAP-17 Wake-word accuracy and CPU on reference hardware
- Not run: CAP-18 Barge-in on real speakers and headphones
- Not run: CAP-19 Bluetooth device loss
- Not run: CAP-20 Insertion into other apps with Accessibility granted
- Not run: CAP-20 Installed Windows run
- Not run: CAP-24 Native control in real target apps
- Not run: CAP-27 Display hot-unplug
- Not run: CAP-28 Open, preview and drag an answer's note artifact from its chip on an installed build
- Not run: CAP-29 Server memory rows
- Not run: CAP-30 Controlled Microsoft 365 test accounts
- Not run: CAP-30 Real Microsoft 365 consent and disconnect on a test tenant
- Not run: CAP-30 Custom MCP stdio server and path pinning on a real Windows machine
- Not run: CAP-30 Graph and https MCP calls behind a TLS-inspecting proxy
- Not run: CAP-31 Real sleep and wake cycles
- Not run: CAP-34 Operator deployment and SSO sign-in
- Not run: CAP-35 Live Entra consent and refresh
- Not run: CAP-37 Real download of the pinned Parakeet files to Ready on an installed lean build (macOS arm64; Windows x64 needs a Windows machine)
- Not run: CAP-37 Cloud-to-on-device fallback on a real Mac: Wi-Fi off mid-meeting with the backup ready, checking the switch, the note and the saved speech route
- Not run: CAP-38 Installed Windows runs
- Not run: CAP-39 Reference-hardware measurements
- Not run: CAP-41 Real Google Meet, Microsoft Teams and Zoom adapters and bot hosting
- Not run: CAP-41 Production mail sender for notes by e-mail
- Not run: CAP-41 App opt-in switch and the taking-notes indicator on an installed build
- Not run: CAP-41 Deployed Operator database migration and a regional database
<!-- availability:end -->

## Not in 2.12
- Métis does not join Microsoft Teams meetings by itself. Use the Join link in the Agenda and start capture as
  usual. After the meeting, speaker names from the Teams transcript are still added when your account can read it.
