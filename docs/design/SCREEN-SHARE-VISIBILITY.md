---
project: Métis
type: behavior-contract
scene: Screen-share visibility of onboarding and the bar
owner-slice: t1171u Totos live
status: implement-exactly
---

# Screen share shows onboarding until the eye hides it

Status: implement-exactly.

Onboarding and the bar are drawn in the overlay window. That window's capture exclusion is
`setContentProtection(contentProtectionOn())`, and `contentProtectionOn()` follows
`settings.contentProtection`. There is no separate onboarding bypass (MQA-338).

The setting defaulted on, so a fresh screen share excluded setup before anyone used the eye next
to the deep-thinking rainbow.

- Default: `contentProtection` is off. The eye is not pressed. There is no hide rainbow. Onboarding and the bar are in the share.
- Eye pressed on: `contentProtection` is on. The overlay, including onboarding, is excluded from capture, and the hide rainbow shows.
- A saved `contentProtection: true` stays hidden. An org-locked key stays locked. Onboarding does not override a hide the user already chose.
- Every place that says who can see Métis (the eye on the bar, the coach badge, the scratchpad, the pre-call popup, Settings) states what is in force, hidden or visible. The eye on the bar, the coach badge and Settings also say that the organization manages a locked setting; the scratchpad and the pre-call popup say the state only. On a system that cannot hide a window it says visible, and offers no hide control.
