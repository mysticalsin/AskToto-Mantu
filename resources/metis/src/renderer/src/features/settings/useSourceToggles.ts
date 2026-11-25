import { useRef, useState } from 'react'
import type { PublicSettings } from '@shared/ipc'

/** Pending source on/off edits with per-save sequencing, for settings maps replaced wholesale by main. */
export function useSourceToggles({
  saved,
  buildPatch,
  patch,
}: {
  saved: Record<string, boolean>
  buildPatch: (merged: Record<string, boolean>) => Partial<PublicSettings>
  patch: (p: Partial<PublicSettings>) => void | Promise<unknown>
}): { setSource(id: string, on: boolean): void; isOn(id: string): boolean } {
  const [, bump] = useState(0)
  const saveSeq = useRef(0)
  const latestClick = useRef<Record<string, number>>({})
  const inFlight = useRef<Record<string, number>>({})
  const pending = useRef<Record<string, boolean>>({})
  for (const [id, on] of Object.entries(pending.current)) {
    if ((saved[id] === true) === on && inFlight.current[id] === undefined) {
      delete pending.current[id]
    }
  }
  const setSource = (id: string, on: boolean): void => {
    const seq = ++saveSeq.current
    latestClick.current[id] = seq
    pending.current = { ...pending.current, [id]: on }
    inFlight.current[id] = seq
    bump((n) => n + 1)
    const merged = { ...saved, ...pending.current }
    const write = Promise.resolve(patch(buildPatch(merged)))
    void write.then(
      () => {
        if (inFlight.current[id] === seq) delete inFlight.current[id]
        bump((n) => n + 1)
      },
      () => {
        if (latestClick.current[id] === seq) delete pending.current[id]
        if (inFlight.current[id] === seq) delete inFlight.current[id]
        bump((n) => n + 1)
      }
    )
  }
  const isOn = (id: string): boolean => pending.current[id] ?? saved[id] === true
  return { setSource, isOn }
}