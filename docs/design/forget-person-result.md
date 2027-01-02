# What a person sees after "Forget this person"

Status: Implemented

## Problem

The card that erases a person sits on that person's own page. A finished erasure removes the record, the page refreshes at
once, and the card goes with it. The result ("Forgotten. 22 items removed from the brain.", or that some saved copies
could not be read and may still mention them) was therefore never on screen. The page said instead: "This record no longer
exists. It may have been merged into another entity." (the wording of that time)

## Decision

The card hands its result to the page before the refresh (`onTold`). While the person's record is gone, the page shows that
result in the place of the record, as a status message. The sentence about a merge stays for a record that is gone for
another reason. The result belongs to the page that is open and is not kept.

Nothing else changes: the same card, the same two steps, the same words. An unfinished erasure keeps the record and the
card, which offers "Try again" as before.

## What a first name counts for

A promise or note that names the person by first name alone goes too, but only from a meeting they took part in where
that word is no part of the name of anyone else there, the user included, and only where it is written with a capital. A
first name that is also an ordinary word (Will, Mark, May) counts only inside a sentence, with no capital word beside it.
Anywhere else it stays, because a removal cannot be undone. The same holds when such a meeting is read again. The rule is in
`src/main/brain/forget-scrub.ts`.

## Where

- `src/renderer/src/components/ForgetPerson.tsx`: `ForgetPerson` (`onTold`), `RecordGone`
- `src/renderer/src/components/BrainRecordPage.tsx`: keeps the result for the open record
