import type { PublicSettings } from '@shared/ipc'

/** Name comes from the signed-in account. Job title is filled only when a value is already in hand. */
export function ssoProfileDraft(input: { accountName?: string; jobTitle?: string }): { name: string; role: string } {
  return {
    name: (input.accountName || '').trim(),
    role: (input.jobTitle || '').trim()
  }
}

