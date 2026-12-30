import type { ErasureReceipt, PreviewResult } from '@shared/data-rights'
import type { ConfirmActionInput } from '../../lib/navigation-guard'

/** One line of the signed-out erase result: what happened to that data, and why. No path and no account id. */
export interface SignedOutEraseAuditLine {
  readonly what: string
  readonly outcome: 'erased' | 'kept' | 'external'
  readonly why: string
}

const SIGNED_OUT_WHY = 'You are signed out.'

const ORGANISATION_LINE = 'Records your organisation keeps are handled by your organisation, not by this erase.'

/** Asked before anything happens. Present tense: the erase has not run. */
const SIGNED_OUT_PROMPT = [
  "Nothing will be erased while you're signed out.",
  'Meetings, notes, memory, assistants and caches on this device stay until you sign in.'
]

/** Shown after the sheet is cancelled or dismissed. Past tense for this device. Organisation records are not this erase. */
const SIGNED_OUT_RESULT = [
  'Nothing was erased.',
  'Meetings, notes, memory, assistants and caches on this device stayed.'
]

/** A computer that reports to no organisation is told nothing about one. */
const sentences = (lines: readonly string[], organisation: boolean): string =>
  (organisation ? [...lines, ORGANISATION_LINE] : lines).join(' ')

/**
 * What a signed-out erase did. Nothing is removed. The summary is the result line after the sheet closes,
 * not the question on the sheet.
 */
export function signedOutEraseAudit(organisation = true): {
  readonly lines: readonly SignedOutEraseAuditLine[]
  readonly summary: string
} {
  const lines: readonly SignedOutEraseAuditLine[] = [
    {
      what: 'Meetings, notes, memory, assistants and caches on this device',
      outcome: 'kept',
      why: SIGNED_OUT_WHY
    },
    ...(organisation
      ? [
          {
            what: 'Records your organisation keeps',
            outcome: 'external' as const,
            why: 'Your organisation handles these. This erase does not.'
          }
        ]
      : [])
  ]
  return { lines, summary: sentences(SIGNED_OUT_RESULT, organisation) }
}

/** The confirm sheet for a signed-out erase. Sign in is not destructive: it does not delete anything. */
export function signedOutEraseConfirmation(organisation = true): ConfirmActionInput {
  return {
    title: 'Sign in to erase?',
    message: sentences(SIGNED_OUT_PROMPT, organisation),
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
  'reset-is-profile-recovery':
    'Settings, your profile and CV, and your context documents stay on this device. You can remove the profile, CV and documents in Settings under Account and Live assistance, unless your organization manages them.',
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
      return 'Sign in first.'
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
