import { useCallback, useEffect, useRef, useState } from 'react'
import { User } from 'lucide-react'
import type { AuthStatus, SignInResult } from '@shared/ipc'
import { Section } from '../../ui/Section'
import { useConfirm } from '../../ui/confirm-context'
import {
  beginMicrosoftSignInAttempt,
  cancelMicrosoftSignInAttempt,
  idleMicrosoftSignInAttempt,
  microsoftAccountFromStatus,
  microsoftSignInErrorLine,
  settleMicrosoftSignInAttempt,
  thrownSignInResult,
  type MicrosoftSignInAttempt
} from '../../lib/microsoft-account'
import { OUTLOOK_SIGN_OUT_CONFIRMATION } from './settings-confirmations'

const btn = [
  'no-drag cl-focus rounded-[8px] bg-[var(--cl-primary)] px-3 py-1.5',
  'text-[12px] font-medium text-white disabled:opacity-60'
].join(' ')
const link =
  'no-drag cl-focus text-[12px] text-[color:var(--cl-muted-foreground)] underline underline-offset-2'

const TENANT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A person's name. A tenant or client id is never shown, even if a status field carries one. */
export function accountDisplayName(name: string): string {
  const value = name.trim()
  if (!value || TENANT_ID.test(value)) return ''
  return value
}

/** A domain the person can recognize. A tenant or client id is never a label. */
export function organizationLabel(domain: string): string | null {
  const value = domain.trim()
  if (!value || value.includes('@') || TENANT_ID.test(value)) return null
  if (!value.includes('.') && /^[0-9a-f-]{16,}$/i.test(value)) return null
  return value
}

function emailDomain(email: string, domain: string): string | null {
  const fromEmail = email.includes('@') ? email.slice(email.indexOf('@') + 1) : ''
  return organizationLabel(fromEmail || domain)
}

/**
 * Settings → AI account card. The same Microsoft seat as Identity: authStatus() is the only source,
 * sign-out uses the same confirmation, and nothing here bypasses the sign-in wall or shows a tenant id.
 */
export function AccountSection({
  onSignOut
}: {
  onSignOut?: () => void | Promise<void>
}): JSX.Element | null {
  const ask = useConfirm()
  const [status, setStatus] = useState<AuthStatus | null>(null)
  const [readError, setReadError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState<MicrosoftSignInAttempt>(idleMicrosoftSignInAttempt())
  const statusRef = useRef<AuthStatus | null>(null)
  const attemptRef = useRef(attempt)
  const readGen = useRef(0)
  const live = useRef(true)
  attemptRef.current = attempt

  const readStatus = useCallback(async (): Promise<void> => {
    const gen = ++readGen.current
    try {
      const next = await window.toto.authStatus()
      if (!live.current || gen !== readGen.current) return
      statusRef.current = next
      setStatus(next)
      setReadError(null)
    } catch (error) {
      if (gen !== readGen.current) return
      if (!live.current || statusRef.current?.signedIn) return
      const message = error instanceof Error ? error.message : 'offline'
      setReadError(microsoftSignInErrorLine(message, undefined))
    }
  }, [])

  useEffect(() => {
    live.current = true
    void readStatus()
    const onFocus = (): void => {
      void readStatus()
    }
    window.addEventListener('focus', onFocus)
    return () => {
      live.current = false
      window.removeEventListener('focus', onFocus)
    }
  }, [readStatus])

  const remember = (next: MicrosoftSignInAttempt): void => {
    attemptRef.current = next
    setAttempt(next)
  }

  const runSignIn = async (): Promise<void> => {
    const next = beginMicrosoftSignInAttempt(attemptRef.current)
    remember(next)
    let result: SignInResult
    try {
      result = await window.toto.signIn()
    } catch (error) {
      result = thrownSignInResult(error)
    }
    if (!live.current) return
    const domain = microsoftAccountFromStatus(statusRef.current)?.domain
    const settled = settleMicrosoftSignInAttempt(attemptRef.current, next.id, result, domain)
    if (!settled) return
    remember(settled)
    if (settled.error) return
    await readStatus()
  }

  const cancel = (): void => {
    remember(cancelMicrosoftSignInAttempt(attemptRef.current))
    void window.toto.cancelSignIn().catch(() => undefined)
  }

  const runSignOut = async (): Promise<void> => {
    if (attemptRef.current.busy) return
    remember({ ...attemptRef.current, busy: true, error: null })
    if (!(await ask(OUTLOOK_SIGN_OUT_CONFIRMATION))) {
      if (!live.current) return
      remember({ ...attemptRef.current, busy: false })
      return
    }
    try {
      if (onSignOut) await onSignOut()
      else await window.toto.signOut()
    } catch {
      if (!live.current) return
      remember({ ...attemptRef.current, busy: false, error: "Métis couldn't sign you out. Try again." })
      return
    }
    if (!live.current) return
    const cleared = statusRef.current
      ? { ...statusRef.current, signedIn: false, email: undefined, name: undefined }
      : null
    statusRef.current = cleared
    setStatus(cleared)
    remember({ ...attemptRef.current, busy: false, error: null })
    await readStatus()
  }

  const account = microsoftAccountFromStatus(status)
  if (!account?.visible && !readError) return null
  if (!account?.visible && readError) {
    return (
      <Section title="Your account" icon={User}>
        <div className="flex flex-col items-start gap-2">
          <p role="alert" className="text-[12px] text-[color:var(--cl-muted-foreground)]">
            {readError}
          </p>
          <button type="button" onClick={() => void readStatus()} className={btn}>
            Try again
          </button>
        </div>
      </Section>
    )
  }

  const name = accountDisplayName(status?.name ?? '')
  const domain = emailDomain(account?.email ?? '', account?.domain ?? '')
  const org = organizationLabel(account?.domain ?? '')
  if (account?.signedIn) {
    return (
      <Section title="Your account" icon={User}>
        <div data-account-card="signed-in" className="flex flex-col items-start gap-1">
          <p className="m-0 text-[13px] font-medium text-[color:var(--cl-foreground)]">{name || 'Microsoft account'}</p>
          {domain ? <p className="m-0 text-[12px] text-[color:var(--cl-muted-foreground)]">{domain}</p> : null}
          {org ? (
            <p className="m-0 text-[12px] text-[color:var(--cl-muted-foreground)]">Organization · {org}</p>
          ) : null}
          <p role="status" className="m-0 text-[12px] text-[color:var(--cl-foreground)]">
            Signed in
          </p>
          {attempt.error ? (
            <p role="alert" className="m-0 text-[12px] text-[color:var(--cl-muted-foreground)]">
              {attempt.error}
            </p>
          ) : null}
          <button type="button" disabled={attempt.busy} onClick={() => void runSignOut()} className={btn}>
            Sign out
          </button>
        </div>
      </Section>
    )
  }
  return (
    <Section title="Your account" icon={User}>
      <div data-account-card="signed-out" className="flex flex-col items-start gap-2">
        <p role="status" className="m-0 text-[12px] text-[color:var(--cl-foreground)]">
          Signed out
        </p>
        {org ? <p className="m-0 text-[12px] text-[color:var(--cl-muted-foreground)]">Organization · {org}</p> : null}
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={attempt.busy} onClick={() => void runSignIn()} className={btn}>
            {attempt.busy ? 'Waiting for your browser…' : 'Sign in with Microsoft'}
          </button>
          {attempt.busy ? (
            <button type="button" onClick={cancel} className={link}>
              Cancel and start over
            </button>
          ) : null}
        </div>
        {attempt.error ? (
          <p role="alert" className="m-0 text-[12px] text-[color:var(--cl-muted-foreground)]">
            {attempt.error}
          </p>
        ) : null}
      </div>
    </Section>
  )
}
