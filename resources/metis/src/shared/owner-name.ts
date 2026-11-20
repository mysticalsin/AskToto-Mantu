/**
 * The one source of the owner's name: what the user typed in their profile. Everything that labels the owner's own
 * lines or leaves the owner out of attendee matching reads it from here.
 */

export interface OwnerNameSettings {
  profile?: { name?: string | null } | null
}

/** The label the owner's lines carry when no name was typed. */
export const OWNER_FALLBACK_LABEL = 'You'

/** The trimmed profile name, or null when none was typed. */
export function ownerDisplayName(settings: OwnerNameSettings): string | null {
  return settings.profile?.name?.trim() || null
}

/** The name on the owner's lines: the typed name, else "You". */
export function ownerLabel(settings: OwnerNameSettings): string {
  return ownerDisplayName(settings) ?? OWNER_FALLBACK_LABEL
}

/** Who the owner is for attendee matching and the transcript backfill: the typed name, and the signed-in email. */
export function ownerIdentity(
  settings: OwnerNameSettings,
  auth: { email?: string | null }
): { name?: string; email?: string } {
  const name = ownerDisplayName(settings)
  return { ...(name ? { name } : {}), ...(auth.email ? { email: auth.email } : {}) }
}
