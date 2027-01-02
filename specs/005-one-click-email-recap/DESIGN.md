# DESIGN: One-click email recap (005)

## Where

Review screen, the single action row under the summary (`ReviewActionRow`, `review/ReviewActions.tsx`).

```
[ Save ]  [ ✉ Email recap ]  [ Disregard ]  ...  [ Export ▾ ]
Opened in your mail app.                        <- status line, only after a click
```

- **Button**: `TextButton` with the `Mail` icon (lucide, already used by the Follow-up heading), label
  "Email recap", title "Open a ready email with this summary in your mail app". Same size and style as the
  other row buttons: no new colours, no new tokens.
- **Order**: right after Save, because sending the recap is the next step after keeping the meeting.
- **States**: enabled when a summary exists and is not streaming; disabled otherwise; hidden while the summary
  is being edited (same rule as the Export menu).
- **Status line**: one line under the row, `aria-live="polite"`, 12 px, `--color-ink-2` for success and the
  paste note, `--color-danger` for the failure. Success clears after 4 s; the paste note and the failure
  stay until the next click or until the user leaves the screen.

## Export menu

"Email recap" stays as the third item and runs the same action, then closes the menu.

## Follow-up section

Before a draft exists the section shows a `TextButton` "Draft with AI" (icon `Sparkles` if the row already uses
it, else `Mail`) next to the "Include our wins" toggle. Everything after generation is unchanged.

## Copy

| Moment | Text |
|---|---|
| Button | Email recap |
| Success | Opened in your mail app. |
| Too long for a link | Opened in your mail app. The full recap is on your clipboard: paste it into the email. |
| Failure | Couldn't open your mail app. The recap is copied: paste it into a new email. |
| Failure, nothing copied | Couldn't open your mail app. Copy the summary and paste it into a new email. |
| AI trigger | Draft with AI |

No em dashes in copy. English only, like the rest of the Review screen.

## Accessibility

The button is a real `<button>`; the status line is a live region so screen readers hear the outcome; focus
stays on the button after the click.

## The AI follow-up

"Draft with AI" opens its text with a "Subject: " line. Open in Mail and Create Outlook draft use that line as the subject
and leave it out of the body; Copy leaves it out too. Without such a line the subject stays "Follow-up: <meeting title>".
