# Speaker identity: rename, remember, saved voices

Design for the speaker label chip, the rename popover and the Speakers settings. Written before the UI, as the standing
rule asks. All copy lives in `src/renderer/src/components/speaker/speaker-copy.ts` and nowhere else.

Status: **Active contract** — implement only what this file states.

## What the person needs

They see "Speaker 2" in a live or saved meeting. In one click they say who it is. Every line of that speaker in the
meeting changes. If they want, Métis recognises the voice in later meetings, on this computer only.

Nothing else changes a name for them. A calendar invite offers names, it never applies one.

## The chip

One element per transcript line: the speaker label. It has four states.

| State | Shows | Behaviour |
|---|---|---|
| Voice label | `Speaker 2` | A button. Tooltip "Rename this speaker". |
| Voice label, not sure | `Speaker 2 (not sure)` | Same button. The suffix is part of the label, never hidden. |
| Person name | `Jane Doe` | Same button, so a wrong name can be fixed. |
| You, or no voice name | `You`, `Them` | Plain text. The operator's own lines are never renamable. |

The chip is also plain text where the screen cannot rename: a meeting that is not saved yet in Review, and the overlap
label "Overlapping speakers".

Keyboard: the chip is a native button, so Tab reaches it and Enter or Space opens the popover. `aria-haspopup="dialog"`
and `aria-expanded` follow the popover.

## The popover

Opens under the chip. One column, 256 px wide, same surface as the other small panels.

1. Title: "Who is this?"
2. Name field, empty, placeholder "Type a name", focused on open. Maximum 80 characters.
3. Suggestions, only when the invite gave some: header "From the invite", one small button per name. A click fills the
   field. It never saves.
4. Checkbox "Remember this voice on this computer", unticked. Hidden, with a note in its place, when a managed lock
   holds saving off, and in a saved meeting while "Save voiceprints" is off (see Saving).
5. Consent line, while the box is ticked: "Métis will save only this voice, on this computer only. It is encrypted,
   never uploaded, and you can delete it any time in Settings."
6. Buttons "Cancel" and "Save". Save is disabled until the name is acceptable.

An acceptable name: spaces collapsed, 1 to 80 characters, no control characters, and not a label the app hands out
("Speaker 4", "Unknown speaker 1", "Overlapping speakers"), not "You" or "Them", not the reserved operator name, and not
ending in "(not sure)".

### Saving

Ticking the box saves exactly that one voice, whatever the "Save voiceprints" setting is, and never changes that
setting. Two limits. A managed lock that holds "Save voiceprints" off wins: the tick is hidden (with a note that the
organisation turned saving off) and the app refuses the save. In a saved meeting (Review) a voice can be remembered
only while "Save voiceprints" is on, because the voice data of a meeting is kept only then: while it is off the tick is
hidden and the popover says to turn on Save voiceprints before the meeting starts. Nothing is saved before Save is
pressed. Automatic saving of other attendees (and the user's own voice) stays
behind the "Save voiceprints" switch, whose description says so in plain words.

### Keyboard and focus

- Enter in the name field saves. Escape closes. Cancel closes.
- Closing puts focus back on the chip.
- Tab order: name, suggestions, checkbox, Cancel, Save.

### Result

On success the field and buttons are replaced by one note and "Close". The notes:

- Renamed, not remembered: "Renamed in this meeting."
- Renamed and remembered: "Renamed. Métis will recognise this voice next time."
- Not enough speech: "Renamed. Not enough speech yet to remember this voice."
- No voice data kept for a saved meeting: "Renamed. This meeting has no saved voice data, so the voice was not remembered."
- Saving is off (turned off in Settings or by the organisation): "Renamed. Saving voices is off, so the voice was not remembered."

### Error states

- The app could not rename: "Could not rename this speaker. Try again." The popover stays open with the name kept.
- The speaker is no longer in the live meeting: "This speaker is no longer in the meeting."

## Settings: Speakers

The two switches that were in the AI card move here unchanged, with the same labels and the same setting keys:
"Speaker identification (beta)" and "Save voiceprints" (shown only while identification is on). Managed settings stay
disabled with the existing managed chip.

Below them, "Saved voices": one row per saved voice, its name and how many samples back it, and a "Delete" action. Delete
asks "Delete this voice?" with "Yes, delete" and "Cancel" in the row. "Forget all voices" asks "Delete every saved
voice?" the same way. The user's own voiceprint is never listed, and "Forget all voices" deletes it too. Listing and
deleting work while signed out: they touch local data only.

Empty state: "No saved voices yet. Rename a speaker in a meeting and tick Remember this voice."

While loading: "Loading saved voices". If the list cannot be read: "Saved voices are not available right now."

## What is stored

Only with identification and saving both on: the voiceprint store, and a sealed file of voice embeddings from the last
20 meetings for 14 days, so a speaker renamed later in Review can still be remembered. Both are erased by "Delete all my
data" and by "Forget all voices". The second is also removed the moment either switch is off (every settings write and
managed-config read sweeps it), pruned of expired meetings once at launch, and loses a meeting's entry when that meeting
is deleted or swept by retention.

## Helper cost (accepted, not reduced)

In the live window analysis the helper holds two embedding sessions of the same model: the diarizer's own (it embeds
every segment to cluster them) and the standalone extractor (it embeds each voice's overlap-free audio for matching),
so each live window is embedded twice. The installed speech runtime (`sherpa-onnx-node` 1.13.3) exposes no
segmentation-only diarizer and no way to hand the diarizer an existing extractor, so one session cannot serve both
without replacing the runtime or writing the segmentation ourselves. The cost was not re-measured for this change; it
stays as the accepted cost until that work is planned.
