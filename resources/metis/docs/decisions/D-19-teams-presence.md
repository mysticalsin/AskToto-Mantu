# D-19: Teams presence

**Status:** Accepted for the desktop. The presence service is not deployed from this repository.

## Decision

The owner answered D-TJ-01 with option A on 2026-11-26: Métis may join a Teams call as an announce-only
participant, with its image and the memo, when Listen starts. That supersedes D-18 for this participant.
D-18's desktop invariants still hold.

D-TJ-04 option A keeps the join row on and the connection keys empty. The package brief recorded that
default as ASSUMED until the owner answered; the owner later confirmed option A. Empty URL and scope
still mean the desktop does nothing new and posts today's chat card.

## What the desktop does

- On Listen start, when the Teams notice is on and presence is configured, it asks the presence service
  to join. The body is the thread id, the join link and a request id. Nothing else.
- An accepted join is invisible on this screen. The audit log records the state. The chat card is not posted.
- Any other result, a timeout, a network error or a missing token posts the chat card once and audits a
  closed fallback reason.
- Listen stop, a renderer crash, sign-out and quitting the app ask the service to leave. Sign-out waits
  for the leave token before the session is dropped. Quit waits at most 1.5 seconds when no other quit
  handler is already holding it, then continues.
- The desktop never calls a Teams calling API, never opens a join link, and has no auto-join setting.

## What still holds from D-18

Joining, the memo and leaving happen in the owner-configured presence service, outside this desktop
process. The D-18 contract test is unchanged: `src/` still has no calling API, no programmatic join-link
open, and no `autoJoin` setting.
