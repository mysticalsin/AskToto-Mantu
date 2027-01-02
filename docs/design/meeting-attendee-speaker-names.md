# Meeting Attendee Speaker Name Detection

Status: Implemented

## Problem

Live meetings failed to resolve remote speakers to the names of the people on the user's calendar invite due to four compounding root causes:

1. **Live session key mismatch:** Live sessions are created under `live:<startedAt>` (wrapped as `keyed:live:<startedAt>` in `speaker-id.ts`), while `speaker-id.ts` and `roster-bindings.ts` only checked exact equality with `LIVE_ROSTER_SESSION` (`'roster-live'`). As a result, `noteLiveCluster` and `screenSpeakerName` never ran on real live meetings.
2. **Calendar attendees never seeded:** `setScreenPeople` and `setScreenUserName` had no active-meeting calendar caller. Known meeting attendees were never supplied to live speaker attribution or the transcript name picker.
3. **No 1-on-1 or live spoken-address attribution:** A 1-on-1 meeting with one other attendee still showed `Speaker 1` (or went unnamed while the embedding model warmed), and multi-person calls did not use in-conversation greetings or vocatives (for example "Hi Orin", "Thanks Sera", "What do you think, Nia?") to bind remote clusters live.
4. **Missing embedding model path and lean fallback:** `speakerModelPath()` only checked `resources/models/speaker/embedding.onnx`, ignoring per-user `<userData>/models/speaker/embedding.onnx`, and lean packages had no delegate hook for reusing the packaged `sherpa-onnx` host.

## Design

### 1. Live Session Key Recognition (`roster-bindings.ts`, `speaker-id.ts`)

- Export `isLiveRosterSessionId(id)` matching `LIVE_ROSTER_SESSION`, `live:*`, and `keyed:live:*`.
- Update `clearTeamsRosterBindings`, `remapRosterBindings` and `labelVoiceCluster` so all live sessions participate while keyed import sessions (`import:*` / `keyed:import:*`) stay isolated.
- In `speaker-id.ts`, prefer a real screen name over a corrected name over a 1-on-1 attendee name, and never let an anonymous screen placeholder (`Speaker B`) shadow a corrected name. No call roster is read: names come from the screen, the invite when there is one, spoken address and the person's corrections.

### 2. Active Calendar Attendee Seeding (`calendar.ts`, `meeting-attendees-context.ts`, `active-meeting-state.ts`)

- `calendarActiveAttendees(nowMs)` reads non-cancelled, non-declined events overlapping `[now - 15 min, now + 20 min]` via Microsoft Graph (main-only, never logged).
- `extractMeetingAttendees` skips all-day events, filters rooms/bots/resources, flips `"Last, First"` to `"First Last"`, strips external/guest suffixes, enriches email-only entries from Brain people or `first.last@domain`, and removes the operator's own identity (`authStatus()` + `settings.profile.name`).
- `refreshActiveMeetingAttendees` seeds `setScreenUserName`, `setScreenPeople`, and in-memory `active-meeting-state` when Listen starts (`warmListenPath`) and on `IPC.meetingActiveAttendees`.

### 3. 1-on-1 Fallback, Live Spoken Clues, and Picker

- **1-on-1 invariant:** `resolveSingleAttendeeForLiveCluster(clusterLabel, clusterCount)` resolves `Speaker 1` to the sole human attendee only when `attendees.length === 1` and `clusterCount <= 1`. As soon as a second voice cluster appears (`clusterCount > 1`), the assumption turns off immediately. When the extractor is unavailable during a 1-on-1 meeting, non-empty audio still resolves to that sole attendee.
- **Live spoken-address clues (`src/shared/live-speaker-clues.ts`):** Builds on `speaker-name-clues.ts` (`ADDRESS_TURN_WINDOW = 2`, `ADDRESS_TIME_WINDOW_MS = 20_000`) to bind an unresolved remote cluster when a different speaker greets or addresses a unique calendar attendee and that cluster replies next. Respects user-locked corrections and never steals an already-assigned attendee name.
- **Speaker picker (`Copilot.tsx`, `ReviewTranscript.tsx`, `SpeakerNameChoices.tsx`):** `useMeetingAttendeeNames` fetches `window.toto.meetingActiveAttendees()` and merges active attendees into `useStableSpeakerChoices` without breaking `React.memo` reference stability. Clicking a name or binding via spoken clue notifies main via `IPC.speakerCorrect` so subsequent audio windows carry the resolved name.
- **Screen gate (`gate.ts`):** Preserves `screenSpeakerGate` (`teams` supported; `zoom`, `meet`, `webex` return `adapter-pending`) while broadening Teams/Zoom/Meet/Webex recognition and exposing `isActiveMeetingWindow`.

### 4. Model Auto-Provisioning & Lean Support

- `src/main/speaker-model-ensure.ts` pins the CAM++ ONNX model (`29,596,979` bytes, SHA-256 `98daf9bcf1c8abf3db374fec4c27a5eda7c58705bb3f180d057b085a72a88bb5`), resolves bundled `resources/models/speaker/embedding.onnx` first and `<userData>/models/speaker/embedding.onnx` second, checks `29.6 MB + 128 MB` disk headroom, downloads via `Electron net.fetch` to `.partial`, verifies byte length + SHA-256, and renames atomically.
- `src/main/speaker-embed-sherpa.ts` exports `computeSherpaEmbeddingInProcess` (using `enableExternalBuffer = false` per MQA-237) and `src/main/speaker-embedding-client.ts` exposes `setLeanSpeakerEmbeddingDelegate` for lean packages with a verified `runtime.asr-sherpa-onnx` inventory.

### 5. After the call

The page right after a call and the name buttons of its transcript offer the invitees of the invite that recording is booked on, asked for by its start time, never of a meeting that runs or starts now. A recording without an invite offers nobody. A meeting opened from History asks for none.

## Privacy & Security Invariants

- Voiceprints remain operator-only; other attendees are never enrolled to disk.
- Calendar attendee reads never log attendee names, emails, or event bodies.
- Import sessions (`import:*`) never receive live screen, roster, or calendar attendee names.
- All IPC handlers enforce `assertMainWindow` and `requireAuth`.

The name buttons on the live transcript are offered only on a paragraph of the other side whose line carries a voice label or a name, the only place a press can rename something. Lines without a voice label are not renamed together: several people can speak on that side.

On the page right after a call, once the meeting is saved, a press renames that voice in the saved file, as on the page from History. Where only the summary is kept, the file has no lines and the press renames the voice on screen.
