import { useEffect, useRef, useState } from 'react'
import { useSourceToggles } from './useSourceToggles'
import { ExternalLink, Newspaper } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import {
  INTEL_SOURCES,
  citationOf,
  type IntelSourceStatus,
  type IntelTestReply
} from '@shared/live-coach/company-intel'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { safeHref } from '@shared/safe-url'
import { Section } from '../../ui/Section'
import { ToggleRow } from '../../ui/Toggle'

const MAJOR_MEDIA_OUTLETS = [
  'BBC',
  'Forbes',
  'Reuters',
  'Bloomberg',
  'FT',
  'WSJ',
  'CNBC',
  'TechCrunch',
  'AP',
  'Economist',
  'Guardian',
  'Les Echos'
] as const
const NEWS_SOURCE_IDS = new Set(['gdelt-news', 'publisher-feeds'])

/** Every source as the catalogue lists it, off, until main answers. A slow or unreadable answer never hides a switch. */
export function withCatalogue(sources: readonly IntelSourceStatus[] | null): IntelSourceStatus[] {
  return sources && sources.length > 0
    ? [...sources]
    : INTEL_SOURCES.map((d) => ({
        id: d.id,
        label: d.label,
        tier: d.tier,
        blurb: d.blurb,
        slot: d.slot,
        needsKey: d.needsKey,
        allowed: false
      }))
}

/** The page stops waiting even if the lookup never answers. Adapters and the summary each have their own shorter limit. */
const INTEL_TEST_TIMEOUT_MS = 20_000

/** "Test with a company": type a name, see the brief the coach would use. The name is all that is sent. */
export function CompanyIntelTest(): JSX.Element {
  const copy = LIVE_COACH_COPY.intel
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [reply, setReply] = useState<IntelTestReply | null>(null)
  const [slow, setSlow] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const attempt = useRef(0)
  useEffect(
    () => () => {
      attempt.current += 1
      if (timer.current) clearTimeout(timer.current)
    },
    []
  )
  // Editing the name abandons the lookup in flight, including a timeout already on screen.
  const onName = (value: string): void => {
    setName(value)
    setSlow(false)
    setBusy(false)
    setReply(null)
    attempt.current += 1
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
  }
  const run = (): void => {
    const company = name.trim()
    if (!company || busy) return
    const mine = ++attempt.current
    let open = true
    const close = (): boolean => open && attempt.current === mine
    setBusy(true)
    setReply(null)
    setSlow(false)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      if (!close()) return
      open = false
      timer.current = null
      setSlow(true)
      setBusy(false)
    }, INTEL_TEST_TIMEOUT_MS)
    const ask = window.toto?.liveCoach?.intelTest
    const finish = (r: IntelTestReply): void => {
      if (!close()) return
      open = false
      if (timer.current) clearTimeout(timer.current)
      timer.current = null
      setReply(r)
      setBusy(false)
    }
    void (ask ? ask(company) : Promise.resolve<IntelTestReply>({ kind: 'off', brief: null })).then(finish, () =>
      finish({ kind: 'off', brief: null })
    )
  }
  return (
    <div className="flex flex-col gap-2 px-1 pt-4" data-intel-test>
      <label htmlFor="intel-test-company" className="text-[13px] font-medium text-[color:var(--cl-foreground)]">
        {copy.testTitle}
      </label>
      <div className="flex gap-2">
        <input
          id="intel-test-company"
          value={name}
          maxLength={80}
          placeholder={copy.testPlaceholder}
          onChange={(e) => onName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && run()}
          className="no-drag cl-focus min-w-0 flex-1 rounded-md border border-[color:var(--cl-border)] bg-transparent px-2 py-1 text-[13px] text-[color:var(--cl-foreground)]"
        />
        <button
          type="button"
          onClick={run}
          disabled={busy || name.trim().length < 2}
          className="no-drag cl-focus rounded-full border border-[color:var(--cl-border)] px-3 py-1 text-[13px] font-medium text-[color:var(--cl-foreground)] hover:bg-[color:var(--cl-muted)] disabled:opacity-50"
        >
          {copy.testButton}
        </button>
      </div>
      {busy && (
        <p role="status" aria-live="polite" className="text-[12px] text-[color:var(--cl-muted-foreground)]">
          {copy.testing}
        </p>
      )}
      {slow && (
        <p role="status" aria-live="polite" className="text-[12px] text-[color:var(--cl-muted-foreground)]">
          {copy.testTimeout}
        </p>
      )}
      {reply?.kind === 'off' && <p className="text-[12px] text-[color:var(--cl-muted-foreground)]">{copy.testOff}</p>}
      {reply?.kind === 'unclear' && (
        <p className="text-[12px] text-[color:var(--cl-muted-foreground)]">{copy.testUnclear}</p>
      )}
      {reply?.kind === 'empty' && (
        <p className="text-[12px] text-[color:var(--cl-muted-foreground)]">
          {reply.failed?.length
            ? copy.testFailed.replace('{sources}', reply.failed.join(', '))
            : reply.unasked
              ? copy.testUnasked
              : copy.testEmpty}
        </p>
      )}
      {reply?.needsContact && (
        <p className="text-[12px] text-[color:var(--cl-muted-foreground)]">{copy.testNeedsContact}</p>
      )}
      {reply?.kind === 'ready' && reply.brief && (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0" aria-label={reply.brief.company}>
          {reply.brief.bullets.map((b, i) => {
            const href = safeHref(b.url)
            const label = citationOf(b)
            return (
              <li key={i} className="text-[13px] leading-relaxed text-[color:var(--cl-foreground)]" title={b.url}>
                {b.text}{' '}
                {href ? (
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-intel-citation-link
                    aria-label={`Open ${label}`}
                    onClick={(e) => e.stopPropagation()}
                    className="no-drag cl-focus inline-flex items-center gap-0.5 rounded-full border border-[color:var(--cl-border)] px-1.5 py-px text-[11px] text-[color:var(--cl-muted-foreground)] transition-colors hover:text-[color:var(--cl-foreground)]"
                  >
                    <span>{label}</span>
                    <ExternalLink size={10} aria-hidden="true" />
                  </a>
                ) : (
                  <span className="text-[color:var(--cl-muted-foreground)]">{label}</span>
                )}
                {b.tip ? <span className="text-[color:var(--cl-muted-foreground)]">{` · ${b.tip}`}</span> : null}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

/**
 * Settings, Coach: company intel. Each source has its own switch and a tier label, and every switch starts off; the
 * coach reads none of them while it is off itself. A source that needs a key is a slot your company sets up later.
 */
export function CompanyIntelSection({
  sources,
  settings,
  patch
}: {
  sources: readonly IntelSourceStatus[] | null
  settings: PublicSettings
  patch(p: Partial<PublicSettings>): void | Promise<unknown>
}): JSX.Element {
  const copy = LIVE_COACH_COPY.intel
  const managed = settings.managedKeys.includes('companyIntelSources')
  const { setSource, isOn } = useSourceToggles({ saved: settings.companyIntelSources })
  return (
    <Section title={copy.title} desc={copy.help} notice="privacy" icon={Newspaper}>
      {sources === null && <p className="px-1 text-[12px] text-[color:var(--cl-muted-foreground)]">{copy.loading}</p>}
      {!settings.liveCoach && (
        <p className="px-1 text-[12px] text-[color:var(--cl-muted-foreground)]">{copy.coachOff}</p>
      )}
      {withCatalogue(sources).map((s) => (
        <div key={s.id} data-intel-source={s.id} data-intel-tier={s.tier} className="flex flex-col gap-0.5 pt-2">
          <span className="flex items-center gap-2 px-1 text-[13px] font-medium text-[color:var(--cl-foreground)]">
            {s.label}
            <span className="rounded-full bg-[var(--cl-primary-soft)] px-2 py-0.5 text-[11px] font-normal text-[color:var(--color-accent-text)]">
              {copy.tiers[s.tier]}
            </span>
          </span>
          <p className="px-1 text-[12px] text-[color:var(--cl-muted-foreground)]">{s.blurb}</p>
          {NEWS_SOURCE_IDS.has(s.id) && (
            <p
              data-intel-outlets={s.id}
              className="px-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]"
            >
              {MAJOR_MEDIA_OUTLETS.join(' · ')}
            </p>
          )}
          <ToggleRow
            label={copy.switchLabel}
            ariaLabel={`${s.label}: ${copy.switchLabel}`}
            on={isOn(s.id)}
            onChange={(on) => setSource(s.id, on, (merged) => patch({ companyIntelSources: merged }))}
            disabled={s.slot || settings.managedKeys.includes('companyIntelSources')}
            managedChip={managed}
          />
        </div>
      ))}
      <CompanyIntelTest />
    </Section>
  )
}
