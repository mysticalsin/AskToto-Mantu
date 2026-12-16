import { useCallback, useEffect, useRef, useState } from 'react'
import { Mail } from 'lucide-react'
import { TextButton } from '../ui'
import type { MailDraftResult } from '@shared/mailto-bounded'
import { buildRecapEmail, type RecapEmailMeta } from './recap-email'

export const MAIL_COPY = {
  button: 'Email recap',
  buttonTitle: 'Open a ready email with this summary in your mail app',
  opened: 'Opened in your mail app.',
  cut: 'Opened in your mail app. The full recap is on your clipboard: paste it into the email.',
  failed: "Couldn't open your mail app. The recap is copied: paste it into a new email.",
  // The email opened cut, but the clipboard refused the full text. Do not claim it holds it.
  cutNotCopied: 'Opened in your mail app, cut to fit. Copy the full summary from this screen.',
  // Nothing was copied (no answer from the app, or the clipboard refused). Do not claim it was.
  noAnswer: "Couldn't open your mail app. Copy the summary and paste it into a new email."
} as const

export type MailStatus = { kind: 'opened' | 'cut' | 'failed'; text: string }

/** How long the plain success line stays. The clipboard note and the failure stay until the next click. */
const SUCCESS_MS = 4000

export function mailOutcomeStatus(result: MailDraftResult): MailStatus {
  if (!result.opened) return { kind: 'failed', text: result.copied ? MAIL_COPY.failed : MAIL_COPY.noAnswer }
  if (result.truncated) return { kind: 'cut', text: result.copied ? MAIL_COPY.cut : MAIL_COPY.cutNotCopied }
  return { kind: 'opened', text: MAIL_COPY.opened }
}

/** Title and date for the subject. A meeting that is not saved yet has no title, so date it by its start. */
export function recapEmailMeta(
  meta: { title?: string; date?: string } | undefined,
  startedAt?: number
): RecapEmailMeta {
  return {
    title: meta?.title || undefined,
    date: meta?.date || (startedAt ? new Date(startedAt).toLocaleDateString() : undefined)
  }
}

/** Opens the default mail app on a ready message and reports the outcome. Never sends anything. */
export function useMailDraft(): {
  open: (email: { subject: string; body: string }) => Promise<void>
  status: MailStatus | null
} {
  const [status, setStatus] = useState<MailStatus | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const busy = useRef(false)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      if (timer.current) clearTimeout(timer.current)
    }
  }, [])

  const open = useCallback(async (email: { subject: string; body: string }): Promise<void> => {
    if (busy.current) return
    busy.current = true
    if (timer.current) clearTimeout(timer.current)
    setStatus(null)
    let next: MailStatus
    try {
      next = mailOutcomeStatus(await window.toto.openMailDraft(email))
    } catch {
      next = { kind: 'failed', text: MAIL_COPY.noAnswer }
    }
    busy.current = false
    if (!alive.current) return
    setStatus(next)
    if (next.kind === 'opened') timer.current = setTimeout(() => setStatus(null), SUCCESS_MS)
  }, [])

  return { open, status }
}

/** One click: the displayed recap (with the user's edits) as a ready email. */
export function useEmailRecap(
  recapText: string,
  meetingMeta: { title?: string; date?: string } | undefined,
  startedAt?: number,
  streaming = false
): { send: () => void; status: MailStatus | null; canSend: boolean } {
  const { open, status } = useMailDraft()
  const send = (): void => {
    void open(buildRecapEmail(recapText, recapEmailMeta(meetingMeta, startedAt)))
  }
  // 005-US1-AS2: a summary exists and has finished streaming.
  return { send, status, canSend: recapText.trim().length > 0 && !streaming }
}

export function EmailRecapButton({ enabled, onClick }: { enabled: boolean; onClick: () => void }): JSX.Element {
  return (
    <TextButton icon={Mail} onClick={onClick} disabled={!enabled} title={MAIL_COPY.buttonTitle}>
      {MAIL_COPY.button}
    </TextButton>
  )
}

/** Polite live region. Always mounted so a screen reader hears the text when it appears. */
export function EmailRecapStatus({ status }: { status: MailStatus | null }): JSX.Element {
  const color = status?.kind === 'failed' ? 'text-[var(--color-danger)]' : 'text-[color:var(--color-ink-2)]'
  return (
    <p aria-live="polite" data-email-recap-status="" className={`m-0 text-[12px] empty:hidden ${color}`}>
      {status?.text}
    </p>
  )
}
