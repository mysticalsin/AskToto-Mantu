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
4. Checkbox "Remember this voice on this computer", unticked.
5. Consent line, only while the box is ticked and saving voiceprints is still off: "Métis will save a voiceprint of
   this person on this computer only. It is encrypted, never uploaded, and you can delete it any time in Settings."
6. Buttons "Cancel" and "Save". Save is disabled until the name is acceptable.

An acceptable name: spaces collapsed, 1 to 80 characters, no control characters, and not a label the app hands out
("Speaker 4", "Unknown speaker 1", "Overlapping speakers"), not "You" or "Them", not the reserved operator name, and not
ending in "(not sure)".

### Saving

Saving voiceprints is switched on only when Save is pressed with the box ticked, never at the moment of ticking, and
then the rename runs. The consent line is what the person read before pressing Save.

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
voice?" the same way. The operator's own echo profile is never listed.

Empty state: "No saved voices yet. Rename a speaker in a meeting and tick Remember this voice."

While loading: "Loading saved voices". If the list cannot be read: "Saved voices are not available right now."

## What is stored

Only with identification and saving both on: the voiceprint store, and a sealed file of voice embeddings from the last
20 meetings for 14 days, so a speaker renamed later in Review can still be remembered. Both are erased by "Delete all my
data", by "Forget all voices", and the second also when either switch is off.
