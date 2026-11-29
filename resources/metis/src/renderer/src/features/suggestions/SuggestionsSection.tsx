/**
 * Suggestions in Settings (G69, CAP-32): the on/off switch, Check now, queue health and the carousel. Opening Settings
 * is a direct request, so nothing here is quiet-gated.
 */
import { useEffect, useState } from 'react'
import type { PublicSettings } from '@shared/ipc'
import { ToggleRow } from '../../ui/Toggle'
import { SuggestionCarousel, useSuggestionList } from './SuggestionCarousel'
import { ackRefusalCopy, queueHealth } from './suggestion-copy'

/** Calendar suggestions need Microsoft sign-in. Until that is known, the row keeps the ordinary sentence. */
export function suggestionsDesc(calendarReady: boolean | null, remembered?: number | null): string {
  if (calendarReady === false) {
    const memory =
      remembered === null
        ? 'Checking whether anything is remembered.'
        : remembered === 0
          ? 'Nothing is remembered yet.'
          : 'It can use what you have asked Métis to remember.'
    return `Off by default. ${memory} Calendar suggestions wait until Microsoft sign-in can read your calendar.`
  }
  return 'Off by default. When on, Métis reads your calendar and memory to suggest what to prepare.'
}

export function SuggestionsSection({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
}): JSX.Element {
  const enabled = settings.suggestionsEnabled === true
  const source = useSuggestionList(enabled)
  const [checking, setChecking] = useState(false)
  const [notice, setNotice] = useState('')
  const managed = (settings.managedKeys ?? []).includes('suggestionsEnabled')
  const [calendarReady, setCalendarReady] = useState<boolean | null>(null)
  const [remembered, setRemembered] = useState<number | null>(null)
  useEffect(() => {
    let alive = true
    const read = window.toto?.authStatus
    if (typeof read !== 'function') return
    void read()
      .then((status) => {
        if (alive) setCalendarReady(status?.signedIn === true)
      })
      .catch(() => {
        if (alive) setCalendarReady(null)
      })
    return () => {
      alive = false
    }
  }, [])
  useEffect(() => {
    let alive = true
    const read = window.toto?.userMemory?.list
    if (typeof read !== 'function') return
    void Promise.resolve(read())
      .then((list) => {
        if (!alive) return
        const items = list && list.status === 'ok' && Array.isArray(list.items) ? list.items.length : null
        setRemembered(items)
      })
      .catch(() => {
        if (alive) setRemembered(null)
      })
    return () => {
      alive = false
    }
  }, [])
  const health = source.list ? queueHealth(source.list) : null
  const calendarWaits = calendarReady === false
  const desc = suggestionsDesc(calendarReady, remembered)

  const checkNow = (): void => {
    setChecking(true)
    setNotice('')
    void window.toto.suggestions
      .checkNow()
      .then((result) => {
        if (!result.ok) setNotice(ackRefusalCopy(result.reason))
      })
      .finally(() => {
        setChecking(false)
        void source.refetch()
      })
  }

  return (
    <div className="flex flex-col gap-2">
      <ToggleRow
        label="Suggestions"
        desc={calendarWaits ? undefined : desc}
        describedBy={calendarWaits ? 'suggestions-calendar-wait' : undefined}
        on={enabled}
        disabled={managed}
        onChange={(v) => {
          patch({ suggestionsEnabled: v })
          setTimeout(() => void source.refetch(), 300)
        }}
      />
      {calendarWaits ? (
        <p
          id="suggestions-calendar-wait"
          className="m-0 px-1 pb-1 text-[12px] leading-snug text-[color:var(--cl-foreground)]"
        >
          {desc}
        </p>
      ) : null}
      {enabled ? (
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="no-drag cl-focus min-h-[28px] rounded-md px-2.5 text-[12px] text-[color:var(--cl-primary)] hover:bg-white/10 disabled:opacity-40"
            disabled={checking}
            onClick={checkNow}
          >
            Check now
          </button>
          <span role="status" aria-live="polite" className="text-[12px] text-[color:var(--cl-muted-foreground)]">
            {notice || health?.text || ''}
          </span>
        </div>
      ) : null}
      {enabled && <SuggestionCarousel mode="settings" source={source} />}
    </div>
  )
}
