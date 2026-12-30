# Live coach: on point or silent

Read with the "Live coach" section of `DESIGN.md`, which keeps placement, consent, states and the copy table.

## What the card shows

One card, or none. A card is: a chip, the line to say (at most 16 words from the model), a short why, and
Used it / Skip. A line written by the model is shown only when code can check it:

| Check | A card is not shown when |
|---|---|
| Quote | its quote is not at least 4 words said in this meeting |
| Length | the line to say is over 16 words |
| Numbers and dates | it holds a number, weekday, month or "tomorrow" style word that was not said, noted or set as the goal |
| Names | it holds a capitalised name that was not said, noted or set as the goal |
| Feelings | it says how someone feels in words nobody said ("you seem", "frustrated") |
| Quoted words | it puts words in quotation marks that were not said |
| Language | it is clearly written in the other language (English or French) |

A sentence's first word counts as a name when a claim follows it ("Dana signed it off.", "Camille confirmera
jeudi."), from a fixed list of verbs in English and French. The check also drops a card that opens with a thing nobody
mentioned ("Pricing is the open point."), and a verb outside the list is not caught.

There are no ready-made objection lines and no discovery filler. A model failure shows nothing.

## Goal line (optional)

The consent card has one text field above Accept and Refuse.

- Label: "Your goal for this call (optional)" / "Votre objectif pour cet appel (facultatif)".
- At most 160 characters. Empty is normal. Accept works without it. Refuse ignores it.
- It is kept in memory for this meeting only. It is never written to disk or to the consent record.
- The field does not take focus by itself. Tab order: goal, Accept, Refuse. Enter in the field means nothing:
  consent always needs a press on a button. The label is a real `<label>`, so a screen reader reads it.
- Accept and Refuse stay the same element with the same classes.

## When the coach stays silent

- The model is asked only for a reason: the other person asks something or raises a concern or risk, you press
  Coach now, or 60 seconds passed with at least 40 new words. Never less than 4 seconds apart.
- The model is told to stay silent when the matter is settled, the talk is social, you are already handling it,
  or the tip repeats one already shown.
- Ready-made checklist questions and the "Then ask" line appear only in Sales and Cold call meetings.
- No "when is that due?" question when the promise already carries a day or date.
- A reply that arrives more than 20 seconds after it was asked is dropped: the moment has passed.

## What it says while it works

| State | English | French |
|---|---|---|
| A question or concern was heard, reply pending | the label for what was heard | the label for what was heard |
| You pressed Coach now and there is nothing | Nothing to add. | Rien à ajouter. |

The label stays until the reply lands (at most 13 seconds), not for a fixed 6 seconds. "Nothing to add."
stays 6 seconds. Both are in a polite live region and never move focus.

## Language

Card text (chip, line, why, question labels, card buttons, heard label) follows the language spoken in the
last lines of the meeting: French or English. Mixed speech takes the language with more words. The consent
question and goal label follow the system language, because nothing has been said yet. Settings, pre-call
brief, scorecard and status lines stay English in this release.

## Turning it on

The Settings switch and every command that needs the coach (Turn on Live Coach, the company prep tool, the demo) ask
first with the same words. After No the coach stays off and the command does nothing: the pre-meeting brief, whose
Coach button asks too, stays on screen until the coach opens.

## Who can see it

The coach window follows Hide from screen capture. While it is on, the line under the card says "Only you can see
this." and the scratchpad says "Hidden from screen share". While it is off, both say "Others can see this if you
share your screen." and the line under the card has a Hide it button. When the company has locked the setting off,
the warning has no button.

## Scratchpad

A note belongs to the meeting in which it is written. It goes into that meeting's draft and saved file under
"Scratchpad notes", ahead of the summary, so it is not part of what is emailed or published as the summary. It is
kept when only the summary is: the draft then holds the notes and marked moments and no transcript. A meeting with notes and no transcript line is saved at Stop for its notes. Words typed on a marked moment count the same; a mark without words does not. A saved meeting opened from History shows
them under "Scratchpad notes" beside the transcript. A note written between meetings waits in the pad for the next one; after a meeting the pad is empty.
Marked moments go into the draft the same way, at once, so a meeting recovered after a crash shows both. Where only
the summary is kept and nothing was transcribed yet, a mark without words makes no draft.
"Saved" shows once the app holds the note for the running meeting. Notes that earlier versions kept without a meeting
stay in the pad under "From before notes were saved with their meeting", each with its own Remove button; they are
added to no meeting.

## Keyboard and screen reader

Unchanged: card buttons are real buttons, Enter on the focused card is Used it, Escape is Skip, nothing is
modal and nothing takes focus on its own. Card text carries `lang="fr"` when French, so a screen reader uses
the right voice.

## Judging it

`scripts/coach-eval/` holds invented meetings and a script that runs them through the app's own request,
prompt, parser and checks. It reports how often the coach spoke, stayed silent, and why a line was dropped.
