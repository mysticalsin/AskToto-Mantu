import { useCallback, useEffect, useState } from 'react'
import { Cloud } from 'lucide-react'
import type { M365StatusViewDto, M365ViewResponse } from '@shared/m365'
import { Section } from '../../ui/Section'
import { CONSENT_CARD, SOURCE_TOGGLES, consentScopes, selectedSources, statusCopy, type M365Source } from './m365-copy'

const btn =
  'no-drag cl-focus rounded-[8px] border border-[var(--cl-input)] bg-white/[0.04] px-3 py-1.5 text-[12px] text-[color:var(--cl-foreground)] hover:bg-white/[0.08] disabled:opacity-50'

/**
 * Microsoft 365 connection (CAP-30). Main owns every decision; this card explains what is asked, runs connect /
 * disconnect and shows the honest state. All text comes from m365-copy.ts (closed vocabulary), never from the network.
 */
export function M365ConnectSection(): JSX.Element {
  const [view, setView] = useState<M365StatusViewDto>({ status: 'not_connected', grantedScopes: [] })
  const [sel, setSel] = useState<Record<M365Source, boolean>>({ mail: true, calendar: true, files: false })
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [needsSignIn, setNeedsSignIn] = useState(false)

  const apply = (r: M365ViewResponse): void => {
    if (r.ok) setView(r.view)
    else setNote('Something went wrong. Try again.')
  }
  const reload = useCallback(async (): Promise<void> => {
    const r = await window.toto.m365.status()
    if (r.ok) setView(r.view)
  }, [])
  useEffect(() => {
    let live = true
    void (async () => {
      try {
        const [settings, auth] = await Promise.all([window.toto.getSettings(), window.toto.authStatus()])
        if (!live) return
        if (settings.microsoftAuth === 'skipped' || !auth.signedIn) {
          setNeedsSignIn(true)
          return
        }
      } catch {
        if (!live) return
      }
      if (live) await reload()
    })()
    return () => {
      live = false
    }
  }, [reload])

  const run = async (op: () => Promise<M365ViewResponse>): Promise<void> => {
    setBusy(true)
    setNote(null)
    try {
      apply(await op())
    } finally {
      setBusy(false)
    }
  }
  const copyLink = async (): Promise<void> => {
    const r = await window.toto.m365.adminConsentUrl()
    if (!r.ok) {
      setNote('No administrator link is available.')
      return
    }
    try {
      await navigator.clipboard.writeText(r.url)
      setNote('Administrator link copied.')
    } catch {
      setNote('Could not copy the link.')
    }
  }

  const copy = statusCopy(view)
  const connected = view.status === 'connected'
  if (needsSignIn) {
    return (
      <Section
        title="Microsoft 365"
        desc="Sign in to Microsoft 365 with read-only access. Ask does not use it in this version."
        icon={Cloud}
      >
        <p className="text-[12px] text-[color:var(--cl-muted-foreground)]">Sign in to enable</p>
      </Section>
    )
  }
  return (
    <Section
      title="Microsoft 365"
      desc="Sign in to Microsoft 365 with read-only access. Ask does not use it in this version."
      icon={Cloud}
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1 rounded-[10px] border border-[var(--cl-border)] bg-white/[0.02] p-3">
          <span className="text-[12px] font-medium text-[color:var(--cl-foreground)]">{copy.title}</span>
          <span className="text-[11px] text-[color:var(--cl-muted-foreground)]">{copy.body}</span>
          {connected && view.grantedScopes.length > 0 && (
            <span className="text-[11px] text-[color:var(--cl-muted-foreground)]">
              Allowed: {view.grantedScopes.join(', ')}
            </span>
          )}
        </div>

        {!connected && copy.actions.includes('connect') && (
          <div className="flex flex-col gap-2 rounded-[10px] border border-[var(--cl-border)] p-3">
            <span className="text-[12px] font-medium text-[color:var(--cl-foreground)]">{CONSENT_CARD.title}</span>
            <ul className="flex list-disc flex-col gap-1 pl-4 text-[11px] text-[color:var(--cl-muted-foreground)]">
              {CONSENT_CARD.lines.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          </div>
        )}

        <ul className="flex flex-col gap-1">
          {SOURCE_TOGGLES.map((t) => (
            <li key={t.source} className="flex items-start gap-2 text-[11px]">
              <input
                type="checkbox"
                id={`m365-${t.source}`}
                className="no-drag cl-focus mt-0.5"
                checked={sel[t.source]}
                disabled={busy || connected}
                onChange={(e) => setSel({ ...sel, [t.source]: e.target.checked })}
              />
              <label htmlFor={`m365-${t.source}`}>
                <span className="font-medium text-[color:var(--cl-foreground)]">{t.label}</span>{' '}
                <span className="text-[color:var(--cl-muted-foreground)]">
                  ({t.scope}) {t.hint}
                </span>
              </label>
            </li>
          ))}
        </ul>
        {!connected && (
          <span className="text-[11px] text-[color:var(--cl-muted-foreground)]">
            Will ask for: {consentScopes(sel).join(', ')}
          </span>
        )}

        <div className="flex flex-wrap gap-2">
          {copy.actions.includes('connect') && (
            <button
              type="button"
              className={btn}
              disabled={busy}
              onClick={() => void run(() => window.toto.m365.connect(selectedSources(sel)))}
            >
              {busy ? 'Waiting for Microsoft…' : 'Connect Microsoft 365'}
            </button>
          )}
          {copy.actions.includes('copy_admin_link') && (
            <button type="button" className={btn} onClick={() => void copyLink()}>
              Copy link for your administrator
            </button>
          )}
          {copy.actions.includes('disconnect') && (
            <button type="button" className={btn} disabled={busy} onClick={() => void run(window.toto.m365.disconnect)}>
              Disconnect
            </button>
          )}
        </div>
        {note && <span className="text-[11px] text-amber-300">{note}</span>}
      </div>
    </Section>
  )
}
