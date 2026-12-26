import { useEffect, useState } from 'react'
import type { CoachMeetingContext } from '@shared/live-coach/meeting-context'

/** How often the open coach asks again. A late read and the next meeting both land inside this window. */
const POLL_MS = 2_000

type AskFn = () => Promise<CoachMeetingContext>
type Subscriber = (next: CoachMeetingContext) => void

interface SharedPoller {
  ask: AskFn
  subscribers: Set<Subscriber>
  timer: ReturnType<typeof setInterval>
  ticket: number
  hasValue: boolean
  value: CoachMeetingContext | null
  pull: () => void
  stopVisibility: (() => void) | null
}

let activePoller: SharedPoller | null = null

function sameContext(a: CoachMeetingContext | null, b: CoachMeetingContext | null): boolean {
  if (a === b) return true
  if (a === null || b === null) return false
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.hidden === true
}

function destroyPoller(poller: SharedPoller): void {
  clearInterval(poller.timer)
  poller.stopVisibility?.()
  poller.stopVisibility = null
  poller.ticket += 1
  if (activePoller === poller) activePoller = null
}

function acquirePoller(ask: AskFn): SharedPoller {
  if (activePoller && activePoller.ask === ask) return activePoller
  if (activePoller) destroyPoller(activePoller)

  const subscribers = new Set<Subscriber>()
  const poller: SharedPoller = {
    ask,
    subscribers,
    timer: null as unknown as ReturnType<typeof setInterval>,
    ticket: 0,
    hasValue: false,
    value: null,
    pull: () => {},
    stopVisibility: null
  }

  const notify = (next: CoachMeetingContext): void => {
    if (poller.hasValue && sameContext(poller.value, next)) return
    poller.hasValue = true
    poller.value = next
    for (const fn of poller.subscribers) fn(next)
  }

  const pull = (): void => {
    if (poller.subscribers.size === 0 || isDocumentHidden()) return
    const mine = ++poller.ticket
    void ask().then(
      (next) => {
        if (activePoller === poller && mine === poller.ticket && poller.subscribers.size > 0) {
          notify(next)
        }
      },
      () => {
        if (activePoller === poller && mine === poller.ticket && poller.subscribers.size > 0) {
          notify({ kind: 'unavailable' })
        }
      }
    )
  }

  poller.pull = pull
  poller.timer = setInterval(pull, POLL_MS)
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    const onVisibility = (): void => {
      if (activePoller === poller && !isDocumentHidden()) pull()
    }
    document.addEventListener('visibilitychange', onVisibility)
    poller.stopVisibility = () => document.removeEventListener('visibilitychange', onVisibility)
  }

  activePoller = poller
  return poller
}

/**
 * Asks main for the meeting's account context after paint, then again while the coach stays open.
 * Listen does not await the ask: the panel renders immediately and replaces the strip when an answer arrives.
 * Multiple active hooks in the same window share one 2s poller, skip unchanged payloads, and pause while hidden.
 */
export function useCoachContext(active: boolean): CoachMeetingContext | null {
  const [value, setValue] = useState<CoachMeetingContext | null>(null)
  useEffect(() => {
    if (!active) {
      setValue((prev) => (prev === null ? prev : null))
      return undefined
    }
    const ask = window.toto?.liveCoach?.contextGet
    if (!ask) return undefined
    const poller = acquirePoller(ask)
    let live = true
    const listener: Subscriber = (next) => {
      if (!live) return
      setValue((prev) => (sameContext(prev, next) ? prev : next))
    }
    const isFirst = poller.subscribers.size === 0
    poller.subscribers.add(listener)
    if (poller.hasValue && poller.value !== null) {
      listener(poller.value)
    } else if (isFirst) {
      poller.pull()
    }
    return () => {
      live = false
      poller.subscribers.delete(listener)
      if (poller.subscribers.size === 0) destroyPoller(poller)
    }
  }, [active])
  return value
}
