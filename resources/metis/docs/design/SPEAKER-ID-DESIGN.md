# Speaker identity: owner voice, naming, rename, saved voices

Design for the speaker label chip, the rename popover, the owner identity setup and the Speakers settings. Written
before the UI, as the standing rule asks. All copy lives in `src/renderer/src/components/speaker/speaker-copy.ts` and
nowhere else. The tables below are the copy, word for word.

Status: **Active contract**. Implement only what this file states. It replaces the earlier "Remember this voice" design
(ISSUES 12:03 and 12:06): Métis saves the voice of one person, the owner, with consent, and nobody else.

## What the person needs

They see "Speaker 2" in a live or saved meeting. In one click they say who it is. Every line of that speaker in the
meeting changes. Métis tells their own lines from everyone else's, and can learn their own voice if they agree, on this
computer only.

Nothing else changes a name for them. A calendar invite offers names, it never applies one. Métis never saves the voice
of anyone else, and a name typed for a voice lasts for that meeting only.

## The chip

One element per transcript line: the speaker label. It has these states.

| State | Shows | Behaviour |
|---|---|---|
| Voice label | `Speaker 2` | A button. Tooltip "Rename this speaker". |
| Voice label, not sure | `Speaker 2 (not sure)` | Same button. The suffix is part of the label, never hidden. |
| Person name | `Jane Doe` | Same button, so a wrong name can be fixed. |
| Suggested name | `Jane Doe · likely` in italics | Same button. See Naming states. |
| Automatic name | `Jane Doe` with the badge `auto` | Same button. See Naming states. |
| Owner | The typed name, or `You` | A button that opens a panel with one action, "Not me". The name itself is set in Settings. |
| No voice name | `Them` | Plain text. |

The chip is also plain text where the screen cannot rename: a meeting that is not saved yet in Review, and the overlap
label "Overlapping speakers".

Keyboard: the chip is a native button, so Tab reaches it and Enter or Space opens the popover. `aria-haspopup="dialog"`
and `aria-expanded` follow the popover.

## Owner identity

The owner is the person at this microphone. Three things identify them, in this order of trust.

1. **The typed name.** Setup asks "What's your name?" and cannot finish without it: 1 to 80 characters after trimming,
   the same rules as any speaker name. It is stored in the profile name and is the one source for the owner label
   (`ownerDisplayName`). Someone who finished setup without a name sees "Add your name so Métis can label your lines."
   in Settings and until then their lines read `You`.
2. **The voice, optional.** Setup and Settings offer "Also learn my voice (optional)". It is off by default. Turning it on
   shows the consent text, and only "I agree" records consent (with the time and the version of the text). Declining
   stores nothing.
3. **The meeting.** Without a saved voice, the dominant voice on the microphone is the owner. The owner is fixed after 20
   seconds of microphone speech; until then every microphone line is provisionally the owner's. When the owner is
   fixed, earlier microphone lines that belong to a different voice are relabelled with that voice's "Speaker N". A
   saved owner voice that matches (cosine 0.55 or more) wins over dominance.

Other voices in the room that reach the microphone get "Speaker N" from the same numbering as the voices heard through
the speakers. A microphone window that matches a voice already heard through the speakers (0.70 or more) is the
speakers playing back into the microphone, not a person in the room, and is dropped.

**This is me** and **Not me** let the person correct the guess. In a live meeting "This is me" on a "Speaker N" line makes
that voice the owner. In a saved meeting that label's lines become the owner's and the former owner's lines get the next
"Speaker N". "Not me" on an owner line does the reverse: that line's voice gets the next "Speaker N" and can then be
renamed. Either way the owner is confirmed, which is what allows a saved voiceprint to be learned (see What is saved).

| Element | Text |
|---|---|
| Button | "This is me" |
| Result | "Marked as you." |
| Button | "Not me" |
| Result | "Marked as another speaker." |
| Fallback owner label | "You" |

Round 8 adds the setup parts, which the onboarding rebuild mounts:

| Element | Text |
|---|---|
| Title | "What's your name?" |
| Placeholder | "Your name" |
| Error | "Add your name to continue." |
| Toggle (off by default) | "Also learn my voice (optional)" |
| Consent when toggled | The consent text in the Settings table below, version `2026-11-19.1` |
| Settings row | "Add your name so Métis can label your lines." |

## The popover

Opens under the chip. One column, 256 px wide, same surface as the other small panels.

1. Title: "Who is this?"
2. Name field, empty, placeholder "Type a name", focused on open. Maximum 80 characters.
3. Suggestions, only when the invite gave some: header "From the invite", one small button per name. A click fills the
   field. It never saves.
4. For a suggested name, a button "Confirm {name}", which names the voice and locks it (see Naming states).
5. A button "This is me" on a voice that is not the owner.
6. Buttons "Cancel" and "Save". Save is disabled until the name is acceptable.

There is no "Remember this voice" box and no consent line: a name never saves a voice.

An acceptable name: spaces collapsed, 1 to 80 characters, no control characters, and not a label the app hands out
("Speaker 4", "Unknown speaker 1", "Overlapping speakers"), not "You" or "Them", not the reserved operator name, and not
ending in "(not sure)".

### Keyboard and focus

- Enter in the name field saves. Escape closes. Cancel closes.
- Closing puts focus back on the chip.
- Tab order: name, suggestions, Confirm, This is me, Cancel, Save.

### Result

On success the field and buttons are replaced by one note and "Close". The note for a rename: "Renamed in this meeting."
The notes for the owner actions are in the Owner identity table.

### Error states

- The app could not rename: "Could not rename this speaker. Try again." The popover stays open with the name kept.
- The speaker is no longer in the live meeting: "This speaker is no longer in the meeting."

## Naming states

Métis may suggest who a voice is, from what is said and who is invited. A name has one of three states.

| State | Meaning | Chip |
|---|---|---|
| Likely | One clue, or two clues of the same kind. | Name in italics with "likely". |
| Automatic | Two independent clues (for example a self-introduction and the invite list). | Name with the badge "auto". |
| Confirmed | The person confirmed or typed it. | Name, no badge. |

Rules:

- The person always wins. Confirming or renaming locks the name, and an automatic change never overrides it.
- A change of state relabels every earlier line of that voice in the live meeting.
- Only confirmed names and automatic names reach the saved transcript. Automatic names are marked so Review shows the
  badge; likely names are not written.
- Live naming never calls the network. If anything fails the voice stays "Speaker N" and transcription goes on.
- The audit records ids, the state and a confidence bucket only: never a name, a text or an email.

| Element | Text |
|---|---|
| Chip, suggested (italic) | "{name} · likely" |
| Suggested tooltip | "Likely {name} ({pct}%). Click to confirm or rename." |
| Badge | "auto" |
| Badge tooltip | "Named automatically from two clues. Click to confirm or rename." |
| Popover button | "Confirm {name}" |
| Notice | "Métis names speakers on this computer from voices and what is said. Let attendees know you are recording." |
| Notice button | "Got it" (sets `speakerId.namingNoticeSeen`) |

## What is saved

One thing: the owner's own voiceprint, and only when all of these hold.

1. The owner agreed (Settings, "Your voice", or setup). Consent is a recorded grant with a time and a text version.
2. The owner was confirmed in that meeting: either "This is me" was used, or one voice on the microphone held 90 percent
   or more of the microphone speech.
3. The voiceprint is learned from that voice's windows only, and only when enough of them were heard.

Everything else follows from that:

- Nobody else is ever saved. Renaming a voice, a name found in a meeting transcript and a calendar invite never become a
  voiceprint. "Voice memory" never adds a person; it only decides whether voices kept from earlier versions are used.
- The voiceprint is stamped with the voice model that made it, and is used only while the installed model is that one.
  After a model change it is not used, the card says so, and the owner learns their voice again.
- A voice saved by an earlier version stays in the store as a "voice from an earlier version", per person, undecided. It
  names nobody until the person marks it Keep, and then only while Voice memory is on.
- A managed policy can hold consent off and Voice memory off. It can never grant consent or turn Voice memory on: a
  managed "granted" is read as no consent.
- Deleting is final: each delete asks first.

## Settings: Speakers

| Element | Text |
|---|---|
| Switch | "Voice memory" |
| Switch description | "Use the voices you kept to recognise people in new meetings. When off, every meeting starts fresh." |
| Card title | "Your voice" |
| Card text, off | "Métis can learn your voice to tell you apart from others in the room. Optional." |
| Card button, off | "Learn my voice" |
| Consent text (version `2026-11-19.1`) | "Métis will learn your voice in your next meeting and save one voiceprint of you. It stays encrypted on this computer, is never uploaded, and only labels your own lines. You can delete it here any time." |
| Consent buttons | "I agree", "Not now" |
| Card, consented | "Métis will learn your voice in your next meeting." |
| Card, learned | "Métis recognises your voice." |
| Card buttons, learned | "Learn again", "Turn off and delete" |
| Owner delete confirm | "Delete your voiceprint?", "Yes, delete", "Cancel" |
| Card, model changed | "The voice model changed. Learn your voice again to keep recognition." |
| Legacy list title | "Voices from earlier versions" |
| Legacy list intro | "Keep a voice for later or delete it. Kept voices are used only while Voice memory is on." |
| Legacy row buttons | "Keep", "Delete" |
| Legacy delete confirm | "Delete this voice?", "Yes, delete", "Cancel" |
| Legacy row states | "Not decided", "Kept", "Older voice model, cannot be used" |
| Popover | Tick and consent removed. Only rename note: "Renamed in this meeting." |

Layout, top to bottom:

1. "Speaker identification (beta)" switch, with the existing managed chip when the organisation sets it.
2. "Add your name" row, only while the typed name is empty.
3. "Your voice" card.
4. "Voice memory" switch.
5. "Voices from earlier versions", only while there are some. Each person is asked one at a time, with no "keep all".
6. "Forget all voices": asks first, then deletes the owner's voiceprint and every voice from an earlier version.

A managed lock disables "Learn my voice" and "Voice memory" with the managed chip. Listing and deleting work while signed
out: they touch local data only. The old "Save voiceprints" switch is gone.

While loading: "Loading saved voices". If the list cannot be read: "Saved voices are not available right now."

## What is stored

On this computer only, sealed (encrypted) at rest:

- The voiceprint store: at most one owner print, and the voices from earlier versions with the person's decision.
  Every print carries its model stamp. The store is rewritten atomically.
- Nothing from meetings. The sealed file of voice embeddings kept from the last 20 meetings, which existed so a speaker
  renamed later in Review could be remembered, is no longer written, and an old one is removed.

Both are erased by "Delete all my data" and by "Forget all voices". The audit records ids, decisions and counts only.

## Helper cost (accepted, not reduced)

In the live window analysis the helper holds two embedding sessions of the same model: the diarizer's own (it embeds
every segment to cluster them) and the standalone extractor (it embeds each voice's overlap-free audio for matching),
so each live window is embedded twice. The installed speech runtime (`sherpa-onnx-node` 1.13.3) exposes no
segmentation-only diarizer and no way to hand the diarizer an existing extractor, so one session cannot serve both
without replacing the runtime or writing the segmentation ourselves. The cost was not re-measured for this change; it
stays as the accepted cost until that work is planned.
