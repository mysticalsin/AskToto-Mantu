# 006 Settings focus: design proposal

- **Date:** 2026-12-16
- **Branch:** `docs/settings-audit`, cut from `github/main` at `72ba3d0c3`
- **Status:** Proposal for Tony's approval. No code changes until approved. Once approved, it becomes
  `spec.md`, `plan.md` and `tasks.md` in this folder through the Spec Kit flow (`specs/README.md`).
- **Evidence:** [`audit.md`](audit.md). Row ids such as `SA-101` or `G9` point at its inventory tables.
- **Out of scope:** the email recap (feature 005).
- **Binding UI rules:** the repository [`DESIGN.md`](../../DESIGN.md) and
  [`docs/design/DESIGN.md`](../../docs/design/DESIGN.md) ("It just works. Install, then Ask. Defaults friendly.
  Power lives in Settings."; Settings is a real surface of at least 880 by 800; Métis voice; no em dashes).

## 1. Why

A tester spent two days with Métis across several meetings and languages and came away with three impressions:
too many settings with unclear purpose, English works better than other languages, and the team should focus on
the basics. The audit backs all three:

- 11 tabs and 603 controls, of which 18% are first-week needs, 21% are administrator plumbing and 7% are
  developer switches (audit section 2).
- The four basics (meeting capture, languages, summaries, privacy) are spread over five tabs, and the summary
  language sits in General under Appearance (audit finding 2).
- The three confusing items are an administrator's licence card, an administrator's speech gateway, and an
  interview-prep profile that a default setup never sends to the model (audit section 4).
- Most help text is hidden behind hover icons, so labels must carry the meaning (audit section 6).
- Every summary prompt and section heading is English, and non-English headings break the structured recap
  (audit section 5).

## 2. Principles

1. **Basics first.** The default view holds only what a person attending meetings needs in week one.
2. **Say what it does.** A label names the outcome in the user's words ("Whose voice to transcribe", not
   "Listen to"). Help is one sentence: what changes, and the default.
3. **One decision, one control.** The same choice is never offered in two places.
4. **Status for everyone, controls for IT.** A user sees whether the company seat and company AI work. Keys,
   URLs, ids and secrets are for administrators.
5. **Nothing is lost.** Every row of the audit has a new home or an explicit removal decision (section 8). Search
   finds everything the user can see. Old deep links still land.
6. **Managed stays visible.** A setting locked by IT stays where it lives with the "Managed by your organization"
   chip; it is never hidden only because it is managed.

## 3. Structure

### 3.1 Four levels

| Level | Who | Shown when | How it looks |
|---|---|---|---|
| **Basics** | Everyone | Always | Five sidebar entries at the top |
| **Advanced** | Occasional and power users | Always available, collapsed by default | A sidebar group "Advanced" that opens with one click and remembers its state; search opens it |
| **Organisation** | Admin/IT | Any `managedKeys`, an Operator URL or licence present, `licenseGateEnabled` on, or the user switches on "Show organisation settings" in Advanced > About & support | One sidebar entry "Organisation", below Advanced |
| **Developer** | Developer/QA | Development builds (`import.meta.env.DEV`) and QA identity builds (`__METIS_QA_IDENTITY__`, `src/preload/feature-apis.ts:54-59`) only | One sidebar entry "Developer", last |

### 3.2 Sidebar

| Basics | Advanced | Organisation (conditional) | Developer (conditional) |
|---|---|---|---|
| Meetings | Appearance | Organisation | Developer |
| Language | Live assistance | | |
| Summaries | AI models | | |
| Privacy | Speech & dictation | | |
| Account | Brain & connections | | |
| | Shortcuts | | |
| | About & support | | |

A default user sees **5** entries, or **12** with Advanced open, instead of 11 tabs that all open on long pages.
Within a Basics section, occasional items that change a basic control sit in a closed "More" fold at the end of
that section (for example the silence failsafe under auto-stop).

### 3.3 Search, deep links, managed settings

- Search covers Basics and Advanced always, and Organisation and Developer only when they are shown. A match in
  Advanced opens the group. The keyword invariant in `settings-tabs.ts:39-45` carries over to the new ids.
- Every current tab id (`personalize`, `profile`, `modes`, `ai`, `connections`, `intelligence`, `audio`,
  `meetings`, `shortcuts`, `privacy`, `about`, and the already-moved `calendar`, `coach`) maps to its new home
  through `MOVED_TABS` (`settings-tabs.ts:302-306`), so redirect notices such as "Add an API key here" still land.
- The header badge "Managed by your organization" becomes a link to the Organisation section, which lists every
  managed setting with its location.

## 4. Basics, control by control

Help text below is meant to be **shown inline** under the control, one line, not in a hover icon (decision D-6).
"From" gives today's location and the audit row.

### 4.1 Meetings: what Métis records, and when

| New label | Inline help | Control | Key | Default | From |
|---|---|---|---|---|---|
| **Whose voice to transcribe**: Everyone / Only the others / Only me | "Everyone needs microphone and screen recording access." | Three cards | `audioSource` | Everyone | Speech & Audio > Listen to, "Both (You + them)", "Them (The other person)", "You (Your mic only)" (SA-100, SA-101) |
| **Microphone**, level meter, **Test microphone** | "If it disconnects, Métis switches to the system default so the recording continues." | Select, meter, button | `micDeviceId` | System default | Speech & Audio > Listen to (SA-102 to SA-107) |
| **Recognise who is speaking** | "Names speakers by their voice, on this computer." | Toggle | `speakerId.enabled` | On | AI Models > Speaker identification, "Speaker identification (beta)" (AI-65) |
| **Offer to record when a call starts** | "Watches for Teams, Zoom, Meet, Webex and Slack calls. Never records without you." | Toggle | call detection (`meeting-workflows`) | Off | Meetings > Call detection & smart stop, "Auto-detect calls" (MS-41) |
| **Record calendar meetings automatically** | "Starts when an Outlook meeting with attendees or a call link begins." | Toggle | `meetingAutoRecord` | Off | Meetings > Notifications, "Auto record meetings" (MS-3) |
| **Remind me before external meetings** | "A short brief appears a few minutes before a meeting with people outside your company." | Toggle | `meetingNotifications` | Off | Meetings > Notifications, "Meeting alerts" (MS-1, MS-2) |
| **Stop recording when the call ends** | "Also stops after a long silence." | Toggle | `smartAutoStop` | On | Meetings > Call detection & smart stop, "Smart auto-stop" (MS-42) |
| More: **Stop after this much silence** / **Wait this long if someone drops and rejoins** | none | Selects | `silenceStopMinutes`, `rejoinGraceSeconds` | 15 min / 90 s | "Silence failsafe (min)", "Rejoin grace (sec)" (MS-43, MS-44) |
| **Suggest a reply when someone asks you a question** | "Drafts a short answer you can say out loud." | Toggle (one control for two keys, D-9) | `autoSuggest` + `interruptionMode` | On | Speech & Audio > In meetings, "Auto-answer" (SA-111), and When Métis speaks up, "Automatic cards" (SA-99) |
| **Show the live transcript** | "Shows the rolling transcript next to suggestions." | Toggle | `showLiveTranscript` | Off | Speech & Audio > In meetings (SA-113) |
| **Stay quiet while I share my screen** | "Holds suggestions and sounds during calls and screen sharing." | Select: Never / During calls and screen sharing / Always | `quietMode` | During calls and screen sharing | Speech & Audio > In meetings, "Quiet mode" (SA-109) |
| **Play a chime when recording starts** | "So everyone hears that Métis is listening." | Toggle | `playListenChime` | On | Speech & Audio > In meetings, "Start-of-recording chime" (SA-115) |
| **Start Métis when I log in** | "So it is ready for your first meeting." | Toggle | `launchAtLogin` | Off | Meetings > Meetings & transcripts, "Launch at login" (MS-39, MS-40) |
| Status: **Transcription: on this computer (Parakeet)**, link "Change speech engine" | none | Read-only line | `asrEngine`, `brokerSpeech` | Parakeet | Speech & Audio > Speech engine status (SA-5) |
| Status: **Calendar: connected as name@company** or "Sign in under Account" | none | Read-only line | `microsoftAuth` | n/a | Meetings > Microsoft / Outlook (MS-6, MS-7) |
| Fallback notices ("Parakeet failed and auto-switched…", "A recent meeting captured your microphone only…") | unchanged | Notices with Dismiss | `asrLastFallbackAt`, `speechLastCloudFallbackAt`, `asrImportTierFallbackAt`, `micOnlyFallbackAt` | null | Speech & Audio (SA-47 to SA-50, SA-108) |

### 4.2 Language: what you speak, and what Métis writes

| New label | Inline help | Control | Key | Default | From |
|---|---|---|---|---|---|
| **Language spoken in your meetings**: "Detect automatically" + languages | "Leave on Detect if your meetings mix languages. The default engine always detects." | Select | `asrLanguage` | Detect automatically | Speech & Audio > Speech engine, "Spoken language", "Auto · detect per phrase" (SA-46) |
| **Write answers in**: "The language of the conversation" + languages | "Typed and screen answers. Live reply suggestions always use the speaker's language." | Select | `outputLanguage` | The language of the conversation | General > Language, "Live answers", "Auto · match the conversation" (G9) |
| **Write meeting summaries in**: "Same as answers" + languages | Shows the effective result, for example "Today: the language spoken in the meeting." or "Today: French." | Select | `summaryLanguage` | Same as answers | General > Language, "Saved summary" (G10) |
| More: **Translate the live transcript into**: Off / English / French / Portuguese (Brazil) / Spanish | "Shows a translation under each line. The original stays." | Select | `liveTranslationTarget` | Off | Speech & Audio > In meetings, "Live translation" (SA-110) |

The effective-language line under "Write meeting summaries in" makes the chain from `summaryLanguage` to
`outputLanguage` to the spoken language visible (audit 5.2). Whether to break that chain is decision D-5.

### 4.3 Summaries: what you get after a meeting

| New label | Inline help | Control | Key | Default | From |
|---|---|---|---|---|---|
| **Meeting type** (sets the summary layout): General, Meeting, Sales, Cold call, Interview, and custom types | One line per type, for example Sales: "Deal snapshot, buying signals, objections, next steps." | Select | `mode` | General | Modes & Coach > Modes, active marker and "Set active" (MC-2, MC-13); also changeable on the bar |
| Status: **Summaries are written in …** with link to Language | none | Read-only line | `summaryLanguage`, `outputLanguage` | n/a | new |
| **Show the full transcript under the summary** | "Off shows the summary first; the transcript stays one click away." | Toggle | `showFullTranscriptInReview` | Off | Speech & Audio > In meetings, "Show full transcript in review" (SA-114) |
| **Where meetings are saved**, "Change folder", "Open" | "Every meeting is saved here when it ends." | Path + buttons | `meetingsFolder` | Métis default folder | Meetings > Meetings & transcripts (MS-28 to MS-30, MS-36) |

### 4.4 Privacy: what Métis sees, keeps and shares

| New label | Inline help | Control | Key | Default | From |
|---|---|---|---|---|---|
| **Hide Métis when I share my screen** | "People watching your share never see Métis." | Toggle | `contentProtection` | On (platform default) | Privacy > Screen capture, "Hide from screen capture" (PA-1) |
| **Métis can read my screen**: Never / Only when I ask / When I ask, and prepare in the background | "Background preparation makes screen answers faster. Nothing leaves this computer until you ask." | One select for three keys (D-9) | `privateView`, `screenAsk`, `backgroundScreenContext` | When I ask, and prepare in the background (today's defaults) | Privacy > Screen capture, "Private View" (PA-2); Screen access (PA-3); Speech & Audio > "Preload screen context (on-device)" (SA-120) |
| **I tell people before I record** | "Your commitment. Métis does not notify anyone for you." | Checkbox | `recordingConsent` | Off (set in onboarding) | Privacy > Recording consent (PA-20) |
| **Show the recording reminder every time** | "Otherwise once a day." | Toggle | `requireConsentIndicator` | On | Privacy > Recording consent, "Require consent reminder" (PA-21) |
| **Post a recording notice in the Teams chat** | "Posts 'Métis is recording this call.' as you, once per Teams meeting." | Toggle | `teamsChatNotice` | On | Meetings > Notifications, "Tell the Teams meeting chat" (MS-4) |
| **Remove secrets before sending to AI** | "Card numbers, API keys and private keys are stripped." | Toggle | `redactSensitive` | On | Privacy > Sensitive data (PA-22) |
| **Remember voices for next time** | "Keeps voiceprints on this computer to name people in later meetings." | Toggle | `speakerId.saveVoiceprints` | Off | AI Models > Speaker identification, "Save voiceprints" (AI-66) |
| **Delete meetings after**: Never / 30 / 90 / 365 days | "Asks before deleting anything." | Select | `transcriptRetentionDays` | Never | Meetings > Danger zone, "Auto-delete meetings older than" (MS-67) |
| **Encrypt saved meetings** | "Meetings on disk can only be read on this computer." | Toggle | `encryptTranscripts` | On | Meetings > Meetings & transcripts (MS-37, MS-38) |
| **Permissions**: Microphone, Screen recording, Accessibility, with "Allow" | unchanged | Status rows | OS state | n/a | Privacy > Permissions (PA-23 to PA-32) |
| **What your organisation receives** (read-only) | "Usage and health, never meeting content." plus the detail line | Status | `operatorReporting` status | n/a | Privacy > Organisation reporting, disclosure and status (PA-36 to PA-38) |
| **Export my data** / **Erase all my data** | unchanged two-step confirmations | Buttons | n/a | n/a | Meetings > Export or erase (MS-73 to MS-76) and Danger zone "Delete everything" (MS-68, MS-72), merged (D-9) |
| More: **What Métis remembers**: follow-up context, saved chats, reused answers, remembered items | as today, shortened | Toggles, list | `askFollowUpMemory`, `askSaveConversations`, `generalAnswerCache`, user memory | as today | Privacy > Conversation memory (PA-9 to PA-19) |
| More: **What Métis notices in the background** | as today | Toggles | ambient observation | as today | Privacy > Background observation (PA-4) |
| More: **Keep meeting audio briefly to improve the transcript** | "Deleted after the transcript is improved." | Toggle | `keepMeetingAudioForCarefulPass` | as today | Privacy > Meeting audio (PA-8) |

### 4.5 Account: you, and your organisation's seat

| New label | Inline help | Control | Key | Default | From |
|---|---|---|---|---|---|
| **Your name** | "Shown instead of 'You' in transcripts and summaries." | Text | `profile.name` | from onboarding | Account > About you, "Name" (A7) |
| **Microsoft account**: "Sign in with Microsoft" / "Signed in as …" / "Sign out" | "Used for your calendar and company sign-in." | Buttons | `microsoftAuth` | signed out | Account > Account (A6) and Meetings > Microsoft / Outlook (MS-6 to MS-11, MS-20), merged (D-9) |
| **Métis seat**: "Provided by your organisation" / "Not activated. Ask your IT team." / "Checking…" | none | Read-only line; "I have a licence key" link opens the key field in Organisation | Operator status | n/a | replaces Account > member pass and Métis licence card (A1 to A5), see D-2 |
| **Company AI**: "Connected" / "Not connected" with "Repair" | "Repair puts back the access that came with Métis." | Status + button | Cloudflare readiness, embedded key | n/a | replaces AI Models > Cloudflare · AI Gateway for users (AI-74 to AI-76), see D-3 |
| **Sign out of Métis**, **Quit** | unchanged confirmations | Buttons | n/a | n/a | Account (A14, A15) |

## 5. Advanced, Organisation, Developer

Section 8 maps every row. This section gives the intent and the renames that matter.

### 5.1 Advanced

- **Appearance:** transparency, "How Métis rests", display, bar look, glow, keep on top (G1 to G8), plus sounds and
  effects from Speech & Audio (SA-116 to SA-118). Renames: "Always keep answers open" becomes "Keep answers on
  screen until I close them"; "Hidden mode glow" becomes "Glow while hidden from screen sharing".
- **Live assistance:** meeting types and their prompts, context documents (MC-1 to MC-18), live coach and its
  connections (MC-19 to MC-26), company intel (MC-27 to MC-42), Meeting Prep 360 on/off and test (MC-43, MC-54 to
  MC-57), suggestion timing (SA-112, SA-119), and the **Sales and cold call profile**: "What you sell" (was
  Role, A8), "Your company" (A9), "Anything else about you" (A12). Interview mode gets its own fields: "The job
  you're interviewing for" (was Job description, A10) and "Your CV" (was Background / résumé, A11). See D-4.
- **AI models:** use your own AI key, saved keys, models (AI-8 to AI-22, AI-23), AI from your CLI (AI-34 to
  AI-43), one Dust card (AI-27 to AI-33 and AI-44 to AI-50, AI-57 to AI-63 merged, D-9), coding level (AI-64),
  backups and limits (AI-67 to AI-73), thinking mode (AI-80, AI-81). Rename "Thinking mode" options to
  "Balanced (recommended)", "Always think harder", "Always fastest", and make the caption name the models of the
  active provider, not always Haiku and Sonnet.
- **Speech & dictation:** one speech engine control (SA-2 to SA-4, SA-6 to SA-11, SA-14 to SA-25, SA-30 to SA-37,
  SA-40, SA-41 merged, D-9), dictation and voice insights (SA-52 to SA-98), names and words (SA-121 to SA-123).
  Rename "Vocabulary corrections" to "Names and words Métis should spell right"; drop the three near-identical
  labels "Transcription source", "Transcript source", "Transcript route" for one "Where speech is transcribed: On
  this computer / In the cloud".
- **Brain & connections:** brain layout (CI-1, CI-3 to CI-7), knowledge graph (CI-23, CI-25 to CI-29), consolidation
  (CI-31, CI-32), published wiki (CI-34 to CI-36, with a privacy notice), time saved (CI-10 to CI-19), CRM and
  product connections (CI-37, CI-38, CI-45, CI-47 to CI-51, CI-59 to CI-62), Pipedream (CI-68 to CI-83), phone
  companion (CI-120 to CI-123), Teams transcript import and shared folders (MS-31 to MS-35), import existing
  history (MS-63 to MS-66, saying the items are saved as voice memos).
- **Shortcuts:** quick commands and keyboard shortcuts as today (MS-77 to MS-118).
- **About & support:** version, updates (PA-50 to PA-57), report a problem (PA-60, W3), diagnostics for support
  (PA-33 to PA-35; the "Never leaves this device" line is corrected to say export is your choice), why Métis,
  thanks, footer links (PA-61 to PA-65), "Replay onboarding" (W7), and the switch "Show organisation settings".

### 5.2 Organisation

One page for IT, grouped as:

- **Seat and licence:** member pass (A1), licence key, status, entitlements, source (A2 to A5; duplicate PA-40 to
  PA-45 removed), self-hosted licence server activation if `licenseGateEnabled`.
- **Organisation reporting:** status, Operator URL, legacy secret, "Open Operator" (PA-36 to PA-39a, PA-46 to PA-48).
- **Company AI gateway:** "Log in to Cloudflare" (renamed "Connect through your Operator"), "Restore shipped key",
  the explanation lines (AI-74 to AI-79).
- **Cloud speech:** transcript route, Cloudflare account id, AI Gateway id (SA-42 to SA-45).
- **Microsoft sign-in setup:** "Change IDs", client id, tenant id, allowed domains (MS-12 to MS-19).
- **Your account (Entra) details** (AI-3 to AI-7), managed banners (AI-1, AI-2, SA-1).
- **Connection credentials:** MCP URLs, API keys and advanced forms for Polo Pre-Sales, Odoo, Spotlight Ref
  (CI-39 to CI-44, CI-46, CI-52 to CI-58, CI-63 to CI-67), custom MCP servers (CI-84 to CI-98),
  operator-managed connections (CI-99), Dust manual setup (AI-51 to AI-55), the coach's Spotlight Ref slot (MC-26).
- **Paid third-party services:** Meeting Prep 360 key, wallet and folder (MC-44 to MC-53).
- **Policies:** the Data handling charter (PA-5 to PA-7), Live coach "turned off" notice (MC-20), and a list of
  every managed setting.

### 5.3 Developer

Custom instructions for every prompt (G11), "Create new local profile & retry" (AI-11), model temperature and
ids (AI-24 to AI-26), Dust debug (AI-56), brain status details (CI-2), knowledge graph internals (CI-24, CI-30),
consolidation internals (CI-33), local AI tools MCP server (CI-101 to CI-103), automations and webhooks (CI-104 to
CI-119, CI-124), on-device audio AI and cleanup model cards (SA-12, SA-13), optional components (SA-26 to SA-29),
Voxtral (SA-38, SA-39), the Whisper large-model fallback banner (SA-51), preserved brain indexes (MS-69 to
MS-71), ratings (PA-58, PA-59).

## 6. Removals and merges

Each needs Tony's yes. None deletes data.

| Item | Rows | Proposal | Why (audit) |
|---|---|---|---|
| "Join the call as Métis" | MS-5 | Hide until it is wired to a setting | Hard-coded, disabled, always on, shows a false "Managed" chip |
| Recap templates, Smart auto-filing | MS-46 to MS-62 | Hide until a rule is applied by the app | Default template only in browser storage; no code applies a filing rule |
| Company intel placeholder sources | among MC-28 to MC-42 | Hide until available | Five permanently disabled switches |
| Intelligence dashboard link, recent meetings list | CI-8, CI-9, CI-20 to CI-22 | Remove from Settings | Navigation, already on the bar and in the command palette (ASSUMED reachable; to confirm in the build) |
| Today's agenda | MS-21 to MS-27 | Remove from Settings | Content, not a setting; reachable from the tray (ASSUMED; to confirm) |
| Duplicate licence card | PA-40 to PA-45 | Remove; one home in Organisation | Same card in two places |
| Speech engine offered three times | SA-2, SA-5, SA-40, SA-7 | One control | Same `asrEngine` choice three times in one card |
| Auto-answer and Automatic cards | SA-99, SA-111 | One control | Both gate automatic answers |
| Private View, Screen access, Preload screen context | PA-2, PA-3, SA-120 | One three-way control | One question: may Métis read my screen? |
| Two Dust cards | AI-27 to AI-33, AI-44 to AI-63 | One card | Same keys, two flows |
| Delete everything and Erase | MS-68, MS-74 | One "Erase all my data" | Overlapping destructive actions |
| Microsoft sign-in twice | A6, MS-6 to MS-11 | One home in Account | Same sign-in in two tabs |

## 7. The three confusing items: what changes

- **D-2, licence.** Account shows one line: "Métis seat: provided by your organisation" or "Not activated. Ask your
  IT team." The pass, key field, entitlements and plan meter move to Organisation. The pass no longer says
  "Personal" when nothing is activated: it says "Not activated" (`IdentityCard.tsx:20-27`).
- **D-3, Cloudflare.** Users see "Company AI: Connected / Not connected" with "Repair". The Cloudflare card and the
  speech ids move to Organisation. The help text stops saying "Nothing to paste." above fields to fill.
- **D-4, About you.** "About you" disappears as a card. Name stays in Account. Role, Company and Notes become the
  Sales and cold call profile; Job description and résumé become Interview fields. The prompt behaviour stays the
  same (same modes read the same fields, `personas.ts:188-191`).

## 8. Move map: every row

Format: rows, today's place, new place. "Same" means the label stays. Renamed labels are in section 4 and 5.

| Rows | Today | New |
|---|---|---|
| W1 | Header badge | Header badge, now a link to Organisation |
| W2, W4, W5, W8 | Header, notices, footer Done | Same |
| W3 | Header and sidebar footer "Report issue" | Header, and Advanced > About & support |
| W6 | 11-tab sidebar | Section 3.2 sidebar |
| W7 | Footer "Replay onboarding" | Advanced > About & support |
| G1 to G8 | General > Appearance | Advanced > Appearance |
| G9, G10 | General > Language | Basics > Language |
| G11 | General > Custom instructions | Developer |
| A1 to A5 | Account > pass and Métis licence | Organisation > Seat and licence; Account keeps one status line |
| A6 | Account > Account (Microsoft) | Basics > Account |
| A7 | Account > About you, Name | Basics > Account, "Your name" |
| A8, A9, A12 | Account > About you | Advanced > Live assistance > Sales and cold call profile |
| A10, A11, A13 | Account > About you | Advanced > Live assistance > Interview mode |
| A14, A15 | Account buttons | Basics > Account |
| MC-1, MC-3 to MC-12, MC-14 to MC-18 | Modes & Coach > Modes, Context documents | Advanced > Live assistance > Meeting types |
| MC-2, MC-13 | Modes & Coach > active mode, Set active | Basics > Summaries, "Meeting type" |
| MC-19, MC-21 to MC-25 | Modes & Coach > Live coach, Connections | Advanced > Live assistance > Live coach |
| MC-20, MC-26 | Coaching-off notice, Spotlight Ref slot | Organisation > Policies, Connection credentials |
| MC-27 to MC-42 | Modes & Coach > Company intel | Advanced > Live assistance > Company intel (placeholders hidden, section 6) |
| MC-43, MC-54 to MC-57 | Modes & Coach > Meeting Prep 360, test | Advanced > Live assistance |
| MC-44 to MC-53 | Meeting Prep 360 key, wallet, folder | Organisation > Paid third-party services |
| AI-1, AI-2 | AI Models banner | Organisation (managed list) and a banner on AI models |
| AI-3 to AI-7 | AI Models > Your account | Organisation |
| AI-8 to AI-10, AI-12 to AI-23 | AI Models > API keys | Advanced > AI models |
| AI-11, AI-24 to AI-26 | API keys internals | Developer |
| AI-27 to AI-33, AI-44 to AI-50, AI-57 to AI-63 | Dust and Dust CLI cards | Advanced > AI models > one Dust card |
| AI-51 to AI-55 | Dust manual setup | Organisation > Connection credentials |
| AI-56 | Dust debug | Developer |
| AI-34 to AI-43 | AI from your CLI | Advanced > AI models |
| AI-64 | Your coding level | Advanced > AI models |
| AI-65 | Speaker identification | Basics > Meetings |
| AI-66 | Save voiceprints | Basics > Privacy |
| AI-67 to AI-73 | Backups & limits | Advanced > AI models |
| AI-74 to AI-79 | Cloudflare · AI Gateway | Organisation > Company AI gateway; status and Repair in Basics > Account |
| AI-80, AI-81 | Thinking mode | Advanced > AI models |
| CI-1, CI-3 to CI-7 | Intelligence > Brain | Advanced > Brain & connections |
| CI-2 | Brain details list | Developer |
| CI-8, CI-9, CI-20 to CI-22 | Intelligence > dashboard link, recent meetings | Removed from Settings (section 6) |
| CI-10 to CI-19 | Intelligence > Time saved | Advanced > Brain & connections |
| CI-23, CI-25 to CI-29 | Intelligence > Knowledge graph | Advanced > Brain & connections |
| CI-24, CI-30 | Knowledge graph internals | Developer |
| CI-31, CI-32 | Brain consolidation | Advanced > Brain & connections |
| CI-33 | Consolidation internals | Developer |
| CI-34 to CI-36 | Published wiki | Advanced > Brain & connections, with a privacy notice |
| CI-37, CI-38, CI-45, CI-47 to CI-51, CI-59 to CI-62, CI-68 | Connections > product cards, connect and disconnect | Advanced > Brain & connections |
| CI-39 to CI-44, CI-46, CI-52 to CI-58, CI-63 to CI-67 | Connections > endpoint URLs, tokens, advanced forms | Organisation > Connection credentials |
| CI-69 to CI-83 | Pipedream | Advanced > Brain & connections |
| CI-84 to CI-98, CI-99 | Custom MCP, operator-managed connections | Organisation > Connection credentials |
| CI-100, CI-120 to CI-123 | Power & integrations, Phone Companion | Advanced > Brain & connections |
| CI-101 to CI-119, CI-124 | Local AI tools, automations, webhooks | Developer |
| SA-1 | Speech managed banner | Organisation (managed list) and a banner on Speech & dictation |
| SA-2 to SA-4, SA-6 to SA-11, SA-14 to SA-25, SA-30 to SA-37, SA-40, SA-41 | Speech engine and model cards | Advanced > Speech & dictation, one engine control |
| SA-5 | Speech engine status | Basics > Meetings, status line |
| SA-12, SA-13, SA-26 to SA-29, SA-38, SA-39, SA-51 | Audio AI cards, optional components, Voxtral, Whisper banner | Developer |
| SA-42 to SA-45 | Cloud speech route and Cloudflare ids | Organisation > Cloud speech |
| SA-46 | Spoken language | Basics > Language |
| SA-47 to SA-50, SA-108 | Fallback notices | Basics > Meetings |
| SA-52 to SA-98 | Dictation, voice insights | Advanced > Speech & dictation |
| SA-99, SA-111 | Automatic cards, Auto-answer | Basics > Meetings, one control |
| SA-100 to SA-107 | Listen to, microphone | Basics > Meetings |
| SA-109, SA-113, SA-115 | Quiet mode, live transcript, chime | Basics > Meetings |
| SA-110 | Live translation | Basics > Language (More) |
| SA-112, SA-119 | Cooldown, instant suggestions | Advanced > Live assistance |
| SA-114 | Full transcript in review | Basics > Summaries |
| SA-116 to SA-118 | Sounds, rainbow ring | Advanced > Appearance |
| SA-120 | Preload screen context | Basics > Privacy, screen control |
| SA-121 to SA-123 | Vocabulary corrections | Advanced > Speech & dictation |
| MS-1 to MS-3 | Meetings > Notifications | Basics > Meetings |
| MS-4 | Tell the Teams meeting chat | Basics > Privacy |
| MS-5 | Join the call as Métis | Hidden (section 6) |
| MS-6 to MS-11, MS-20 | Meetings > Microsoft / Outlook sign-in | Basics > Account (merged); status line in Basics > Meetings |
| MS-12 to MS-19 | Microsoft IDs | Organisation > Microsoft sign-in setup |
| MS-21 to MS-27 | Today's agenda | Removed from Settings (section 6) |
| MS-28 to MS-30, MS-36 | Meetings folder | Basics > Summaries |
| MS-31 to MS-35 | Teams transcripts, team folders | Advanced > Brain & connections |
| MS-37, MS-38 | Encrypt transcripts | Basics > Privacy |
| MS-39, MS-40 | Launch at login | Basics > Meetings |
| MS-41 to MS-45 | Call detection & smart stop | Basics > Meetings (MS-43, MS-44 in More) |
| MS-46 to MS-62 | Recap templates, Smart auto-filing | Hidden (section 6) |
| MS-63 to MS-66 | Import existing history | Advanced > Brain & connections |
| MS-67 | Auto-delete older than | Basics > Privacy |
| MS-68, MS-72 to MS-76 | Delete everything, Export or erase | Basics > Privacy, merged |
| MS-69 to MS-71 | Preserved brain indexes | Developer |
| MS-77 to MS-118 | Shortcuts | Advanced > Shortcuts |
| PA-1 to PA-3 | Screen capture, Screen access | Basics > Privacy, one screen control plus "Hide Métis…" |
| PA-4, PA-8 to PA-19 | Background observation, Meeting audio, Conversation memory | Basics > Privacy (More) |
| PA-5 to PA-7 | Data handling charter | Organisation > Policies, link in About & support footer |
| PA-20 to PA-32 | Recording consent, Sensitive data, Permissions | Basics > Privacy |
| PA-33 to PA-35 | Usage, Diagnostics | Advanced > About & support |
| PA-36 to PA-38 | Organisation reporting disclosure and status | Basics > Privacy, read-only |
| PA-39, PA-39a, PA-46 to PA-48 | Open Operator, Operator URL, secret | Organisation > Organisation reporting |
| PA-40 to PA-45 | Duplicate licence card | Removed (one home in Organisation) |
| PA-49 | `sendAskText` (no control today) | No control (unchanged) |
| PA-50 to PA-57, PA-60 to PA-65 | Updates, report, about, footer | Advanced > About & support |
| PA-58, PA-59 | Ratings | Developer |

## 9. Summary quality (decision D-5)

Not a Settings change, but the tester's "it works better in English" belongs to the basics. Proposed in order of
value for effort (audit 5.5):

1. One line in the recap and summary prompts: keep every `##` heading exactly as given, in English, whatever
   language the body is written in. Fixes structure for every language at once (`src/shared/prompts.ts`,
   `src/main/personas.ts:98-127`, `src/main/import-recap.ts:90-99`).
2. A short native style line for French, Portuguese and Spanish next to `HUMAN_STYLE`.
3. The effective-language line in Language (section 4.2), so a user sees which language the summary will use.
4. A CI-only eval: one synthetic meeting in English, French, Portuguese and Spanish through the default route,
   checking the body language, parsed headings and action items.
5. Decide whether "Same as answers" should instead mean "the language spoken in the meeting" for summaries
   (today it follows `outputLanguage` first). Changing it alters behaviour for users who set an answers language.

## 10. Delivery

### 10.1 Phases

| Phase | Scope | Data change | Risk |
|---|---|---|---|
| 1. Words and visibility | Labels and inline help for Basics (section 4); hide Organisation and Developer items in place behind the visibility rule; hide non-working controls (section 6, first three rows); seat and Company AI status lines | None | Low: copy tests and HIG tests change |
| 2. Regroup | New sidebar and sections, moves per section 8, `MOVED_TABS` for every old id, search scope, header badge link | None (UI state for Advanced and "Show organisation settings" in local storage, like `settings-last-pane`) | Medium: deep links, search invariant, many tests |
| 3. Merges and summaries | One-control merges (section 6, last seven rows), summary prompt line, style lines, eval | Merged controls write existing keys; no schema change unless D-5 changes semantics | Medium: behaviour of merged controls |

Each phase is its own ticket and pull request, under the code factory procedure (`AGENTS.md` section 7), with
`docs/design/` notes for UI work.

### 10.2 Constraints found in the code

- `SettingsRoot.tsx` is 867 lines, over the 800-line cap enforced by `scripts/check-architecture.mjs`, so it must not
  grow. Phase 2 moves the inline General, Account and Privacy blocks into section components, which shrinks it.
  `DustSetup.tsx` (885) and `ApiKeyOne.tsx` (846) are also over the cap; the Dust merge must land in a new file,
  not by growing either.
- `settings-tabs.ts` keeps the keyword invariant: every card title must appear in its tab's keywords
  (`settings-tabs.ts:39-45`). The Meetings tab already misses several (audit 3.8).
- Settings descriptions only show for notices (`Section.tsx:9-20`). Inline help for Basics needs an explicit
  exception (D-6).
- `managedKeys` behaviour stays: locked controls stay visible in their new home.
- Tests run only in CI (D-28). Affected suites include `settings-tabs.test.ts`, `settings-search.test.ts`,
  `settings-hig.browser.test.ts`, `settings-pass-1.test.tsx`, `settings-r6-copy.test.ts` and the `*.copy.test.ts` files.

## 11. Acceptance criteria

Numbered for the future `spec.md`; "Checked by" will name the test.

- **SETFOCUS-AC-1.** Given a release build with no managed settings, no Operator URL and no licence, when Settings
  opens, then the sidebar shows Meetings, Language, Summaries, Privacy, Account and a closed Advanced group, and
  no Organisation or Developer entry.
- **SETFOCUS-AC-2.** Given Advanced is closed, when the user searches "dictation", then Advanced opens and Speech &
  dictation is selected.
- **SETFOCUS-AC-3.** Given any key in `managedKeys`, or an Operator URL or licence is present, when Settings opens,
  then Organisation is listed and shows every managed setting with its location.
- **SETFOCUS-AC-4.** Given a packaged build without QA identity, when Settings opens or the user searches any
  Developer item, then Developer is never listed and search returns no Developer match.
- **SETFOCUS-AC-5.** Given a caller opens Settings with any old tab id (`personalize`, `profile`, `modes`, `ai`,
  `connections`, `intelligence`, `audio`, `meetings`, `shortcuts`, `privacy`, `about`, `calendar`, `coach`), when it
  opens, then the new home section of that content is selected and the notice shows.
- **SETFOCUS-AC-6.** Given the settings keys rendered before phase 2, when phase 2 ships, then each key has exactly
  one control in the new structure, except keys hidden or removed in section 6.
- **SETFOCUS-AC-7.** Given an existing settings file, when phases 1 and 2 ship, then no stored value changes.
- **SETFOCUS-AC-8.** Given no licence is activated, when Account opens, then it shows "Not activated. Ask your IT
  team." and no key field, and the member pass never shows the word "Personal".
- **SETFOCUS-AC-9.** Given a release build with the embedded Cloudflare credential, when Account opens, then it
  shows "Company AI: Connected" and no Cloudflare account id or gateway id field is visible outside Organisation.
- **SETFOCUS-AC-10.** Given both language selects are on their defaults, when Language opens, then the summary line
  reads that summaries follow the language spoken in the meeting.
- **SETFOCUS-AC-11 (phase 3).** Given a Portuguese or Spanish meeting summarised with default settings, when the
  recap is saved, then its title, decisions and action items are parsed (not empty).

## 12. Decisions for Tony

| Id | Decision | Recommendation |
|---|---|---|
| D-1 | Adopt the four levels and the sidebar in section 3 | Yes |
| D-2 | Licence: one seat line in Account; pass and key entry in Organisation; "Not activated" instead of "Personal" | Yes |
| D-3 | Cloudflare: users see Company AI status and Repair; card and speech ids in Organisation | Yes |
| D-4 | About you: Name in Account; Sales profile and Interview fields in Live assistance | Yes |
| D-5 | Summary language: heading line, native style lines, effective-language line, eval; and whether "Same as answers" should mean "same as the meeting" | Yes to the first four; keep today's meaning until the eval shows a need |
| D-6 | Show one line of help inline for Basics, an exception to the notices-only rule in `Section.tsx` | Yes |
| D-7 | Remove navigation and content from Settings (dashboard link, recent meetings, today's agenda) | Yes, after confirming each is reachable elsewhere in the build |
| D-8 | Hide non-working controls until wired (Join the call, templates, auto-filing, placeholder sources) | Yes |
| D-9 | Merge duplicate controls (section 6, last seven rows) in phase 3 | Yes |
| D-10 | Developer level only in development and QA identity builds, with no user switch | Yes |
| D-11 | Data handling charter: move to Organisation and make it organisation-provided text rather than hard-coded French | Yes, as a follow-up ticket |
| D-12 | Reuse the internal "regrouped Settings" work noted in `specs/003-friendly-app/spec.md`, if it exists | Tony to say |
