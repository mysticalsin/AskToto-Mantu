---
project: Métis
type: scene-contract
scene: Onboarding coach showcase
owner-slice: t1310u coach presented on onboarding
status: implement-exactly
---

# Onboarding coach showcase

Status: implement-exactly

The coach is presented on the coach step. It is a right-edge showcase, not an
overlay-position option and not a Settings switch. The coach stays off unless
the person chooses Turn on now. In a replay with the coach already on, the step
says it is on, Turn on now is marked, and Turn on later switches it off. When the
company locks the coach, the step shows it as it is, both buttons are off and the
step says "Managed by your organization".

## What the person sees

On the coach step, a glass stage sits on the right. A transcript pill stays at
the top of that stage. The coach drawer slides in from the right (360ms,
`--ease-spring`, inside the 320-380ms in budget). A disc scales in, then two
lines fade up (180ms panel-in): "Who they are, and what came up before." and
"The top bar stays the transcript and your questions."

Copy:

- Heading: You have a coach
- Lead: It lives on the right and slides in beside your meeting with customer context. It is not a setting you choose.
- Caption: The coach slides in from the right.
- Cue: Who they are, and what came up before.

There is no radio and no placement write on this surface. Pointer events stay
off so the coach step's own choices and Continue keep working. There is no Skip.

Reduced motion paints the settled drawer with no slide.

## What this does not change

Hidden, Island, and Bar, and the overlay position picker, stay with the
always-top / top-bar work. This showcase does not edit those pickers. The coach
choice on this step shows the present setting, which is off on a first run.
