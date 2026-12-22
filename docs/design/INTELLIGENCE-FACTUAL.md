# Mantu Intelligence shows only what a meeting supports

Scope: the Intelligence window. It reuses the existing tokens and components; no new colours.

## States

| State | Where | How it looks |
|---|---|---|
| Meetings could not be read | Today, above the content, or alone when nothing else exists | The existing amber notice: count, link to Stats, one Retry button (same call as Update Intelligence) |
| Only a keyword draft supports a record or a promise | Deal, account and person headers, promise rows, the meetings list | Small amber "Unconfirmed" tag (`components/UnconfirmedTag.tsx`) |
| Win likelihood nobody reviewed | Deal details | "Good (unconfirmed)" with the existing Accept control; no colour, no chart count |
| Stage not stated | Deal details, account list | "Stage unknown" |
| Paraphrase | Claims, coaching sources | Plain text, no quote marks. "Quoted evidence" only when every item has a quote |

## Not covered yet

Opening the source meeting from a fact.
