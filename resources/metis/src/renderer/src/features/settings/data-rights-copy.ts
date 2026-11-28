import type { ErasureReceipt, PreviewResult } from '@shared/data-rights'
import type { ConfirmActionInput } from '../../lib/navigation-guard'

/** One line of the signed-out erase result: what happened to that data, and why. No path and no account id. */
export interface SignedOutEraseAuditLine {
  readonly what: string
  readonly outcome: 'erased' | 'kept' | 'external'
  readonly why: string
}

const SIGNED_OUT_WHY = 'You are signed out.'
const SIGNED_OUT_ORG =
  'Records your organisation keeps are handled by your organisation, not by this erase.'

/** A known empty meeting list is not listed as data that stays. An unknown list keeps the ordinary sentence. */
function signedOutDeviceLine(tense: 'stay' | 'stayed', savedMeetings?: number | null): string {
  if (savedMeetings === 0) {
    return tense === 'stay'
      ? 'There is no saved meeting. Notes, memory, assistants and caches on this device stay until you sign in.'
      : 'There is no saved meeting. Notes, memory, assistants and caches on this device stayed.'
  }
  return tense === 'stay'
    ? 'Meetings, notes, memory, assistants and caches on this device stay until you sign in.'
    : 'Meetings, notes, memory, assistants and caches on this device stayed.'
}

/** Asked before anything happens. Present tense: the erase has not run. */
function signedOutPrompt(savedMeetings?: number | null): string {
  return [
    "Nothing will be erased while you're signed out.",
    signedOutDeviceLine('stay', savedMeetings),
    SIGNED_OUT_ORG
  ].join(' ')
}

/** Shown after the sheet is cancelled or dismissed. Past tense for this device. Organisation records are not this erase. */
function signedOutResult(savedMeetings?: number | null): string {
  return ['Nothing was erased.', signedOutDeviceLine('stayed', savedMeetings), SIGNED_OUT_ORG].join(' ')
}

/**
 * What a signed-out erase did. Nothing is removed. The summary is the result line after the sheet closes,
 * not the question on the sheet. A known empty meeting list is not reported as kept.
 */
export function signedOutEraseAudit(savedMeetings?: number | null): {
  readonly lines: readonly SignedOutEraseAuditLine[]
  readonly summary: string
} {
  const lines: readonly SignedOutEraseAuditLine[] = [
    {
      what:
        savedMeetings === 0
          ? 'Notes, memory, assistants and caches on this device'
          : 'Meetings, notes, memory, assistants and caches on this device',
      outcome: 'kept',
      why: SIGNED_OUT_WHY
    },
    {
      what: 'Records your organisation keeps',
      outcome: 'external',
      why: 'Your organisation handles these. This erase does not.'
    }
  ]
  return { lines, summary: signedOutResult(savedMeetings) }
}

/** The confirm sheet for a signed-out erase. Sign in is not destructive: it does not delete anything. */
export function signedOutEraseConfirmation(savedMeetings?: number | null): ConfirmActionInput {
  return {
    title: 'Sign in to erase?',
    message: signedOutPrompt(savedMeetings),
    confirmLabel: 'Sign in'
  }
}

/** What the person is told about each closed code a receipt can carry. No path, no error text: only these sentences. */
const EXCEPTION_COPY: Readonly<Record<string, string>> = {
  'cloud-sync-recycle-bin':
    'Copies kept by OneDrive or your other devices are outside Métis. Empty the OneDrive recycle bin and delete them on your other devices.',
  'operator-endpoint-missing':
    "Records your organisation keeps are not removed from here. Ask your organisation's administrator to delete them.",
  'memory-server-owner-delete-missing': 'Some memory held outside this device could not be removed from here yet.',
  'audit-chain-integrity': 'The security log is kept. It records that something happened, never what it contained.',
  'proof-of-erasure': 'This receipt is kept as proof of what was erased.',
  'recognise-owner-and-keep-fence': 'A small record that this account was erased is kept so nothing comes back.',
  'reset-is-profile-recovery': 'Settings are kept. Use Reset to archive them.',
  'no-eraser': 'Métis could not erase this part.',
  'erase-failed': 'Métis could not erase this part.',
  'still-present': 'Some of this was still there after erasing.',
  'fence-write-failed': 'Nothing was erased, because Métis could not record the erasure safely.',
  'owner-changed':
    'The account changed while erasing. Sign in with the account that asked for the erasure and erase again.'
}

export const exceptionText = (code: string): string => EXCEPTION_COPY[code] ?? 'Not removed.'

/** The confirm card for the erase action. Counts and labels only. */
export function erasureConfirmation(preview: Extract<PreviewResult, { ok: true }>): ConfirmActionInput {
  const meetings = preview.items.find((item) => item.store === 'meetings')?.count
  if (meetings === 0) {
    return {
      title: 'Erase all my Métis data?',
      message:
        'There is no saved meeting. Métis will permanently remove notes, memory, assistants and caches for this account from this device. It cannot be undone. Copies kept in the cloud or on other devices are not removed.',
      confirmLabel: 'Erase Everything',
      destructive: true
    }
  }
  const what =
    meetings === undefined
      ? 'every saved meeting, note, memory, assistant and cache'
      : `${meetings} saved meeting${meetings === 1 ? '' : 's'}, plus every note, memory, assistant and cache`
  return {
    title: 'Erase all my Métis data?',
    message: `Métis will permanently remove ${what} for this account from this device. It cannot be undone. Copies kept in the cloud or on other devices are not removed.`,
    confirmLabel: 'Erase Everything',
    destructive: true
  }
}

export function refusalText(reason: string): string {
  switch (reason) {
    case 'meeting-recording':
      return 'Stop the meeting that is recording first.'
    case 'busy':
      return 'An erasure is already running.'
    case 'expired':
      return 'That took too long. Try again.'
    case 'signed-out':
      return 'Sign in with Microsoft in Settings → Meetings first.'
    default:
      return "Couldn't do that. Try again."
  }
}

export function receiptSummary(receipt: ErasureReceipt): { headline: string; notes: string[] } {
  const erased = receipt.stores.filter((s) => s.outcome === 'erased').length
  const notes = [...new Set(receipt.exceptions.map((e) => exceptionText(e.code)))]
  const places = `${erased} place${erased === 1 ? '' : 's'}`
  return {
    headline:
      receipt.failed > 0
        ? `Erased ${places}; ${receipt.failed} could not be erased.`
        : `Erased ${places}. Nothing failed.`,
    notes
  }
}
