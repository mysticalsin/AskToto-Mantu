// Desk Tap Control refuses to arm on a profile calibrated against a different microphone (the mic is part
// of the acoustic model). That refusal is a STANDING state — "paused until you recalibrate" — not an
// event, so it is derived from the settings snapshot rather than latched in
// React state. A latched flag was cleared whenever the profile object identity changed, which happens
// on every settings read, so the warning vanished and the feature went silently dead.
// "No explicit device selected" never counts as a mismatch.
export function tapProfileMismatch(
  tap: { enabled: boolean; profile: { micDeviceId: string } | null } | undefined,
  micDeviceId: string | undefined
): boolean {
  return Boolean(tap?.enabled && tap.profile && micDeviceId && tap.profile.micDeviceId !== micDeviceId)
}
