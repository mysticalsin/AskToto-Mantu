---
project: Métis
type: scene-contract
scene: Onboarding demo bottom strip
status: implement-exactly
---

# Onboarding demo footer

Status: implement-exactly

The reveal demo is four parts (listen, suggestion, fact-check, recap). The bottom
strip is one contract for all four.

## The strip

Exactly three actions, same labels, same roles, every part:

| id | label | role |
| --- | --- | --- |
| previous | Previous | previous part; on part 1, leave only when a scene is behind |
| replay | Replay the step | restart the current part |
| next | Next | next part; on the last part, leave the demo |

No Pause, Resume, Set me up, or a fourth bottom action. The four parts show the
same three labels. The window still pauses the clip while hidden. Last-part Next
is the way out of the demo.

The buttons stay outside `.scene-enter`, use `onboard-cta`, and stay at full opacity.
