/**
 * CAP-41 identity helpers (CAP41-H1). Two rules live here:
 *  - The name a bot announces is derived from the VERIFIED address on the server, never from client text (S2).
 *  - Audit rows never hold an address: the actor is `user:<claim id>` or `user:<keyed hash>` (P-A). The hash is an
 *    HMAC under the vault key, so it supports "who did what" and per-person lookups (data-rights export/erase)
 *    without being reversible or guessable from an address list.
 */
import { hmacHex } from './hmac'

const MAX_NAME_CHARS = 60
const MAX_NAME_WORDS = 4

/** "ada.example@corp.test" -> "Ada Example". Letters only, bounded, title-cased; "Participant" when nothing is left. */
export function displayNameFromIdentity(verifiedEmail: string): string {
  // A `+tag` suffix is a mailbox detail, not a name.
  const local = (verifiedEmail.split('@')[0] ?? '').split('+')[0] ?? ''
  const words = local
    .split(/[._+\-\s]+/)
    .map((w) => w.replace(/[^\p{L}]/gu, ''))
    .filter((w) => w.length > 0)
    .slice(0, MAX_NAME_WORDS)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
  const name = words.join(' ').slice(0, MAX_NAME_CHARS).trim()
  return name.length > 0 ? name : 'Participant'
}

/**
 * Text that is safe to show in a visible announcement: control, bidi and invisible characters and link-like text are
 * removed, whitespace collapsed, length bounded. Applied again when the bot name is built, whatever the stored value.
 */
export function announcementSafeName(raw: string): string {
  const cleaned = raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g, ' ')
    .replace(/https?:\/\/\S*/gi, ' ')
    .replace(/[<>@]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NAME_CHARS)
    .trim()
  return cleaned.length > 0 ? cleaned : 'Participant'
}

/** `user:<24 hex>`, or undefined when no key is configured (callers then fall back to claim-id actors). */
export async function auditActorFor(key: string | undefined, userId: string): Promise<string | undefined> {
  if (!key) return undefined
  return `user:${(await hmacHex(key, `cap41-audit|${userId}`)).slice(0, 24)}`
}
