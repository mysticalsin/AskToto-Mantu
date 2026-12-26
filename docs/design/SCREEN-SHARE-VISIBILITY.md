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
