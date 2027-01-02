/** The meeting and words Mantu Intelligence asked to see, held until the Review shows that meeting. */
import { useEffect, useRef } from 'react'
import type { OpenSourceRequest } from '@shared/source-open'

let target: OpenSourceRequest | null = null
const listeners = new Set<() => void>()

export const sourcePassage = {
  get: (): OpenSourceRequest | null => target,
  set(next: OpenSourceRequest | null): void {
    target = next
    listeners.forEach((listener) => listener())
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
}

/** Opens the asked meeting the app's own way: behind the unsaved-changes guard, unfolding a minimized bar first. */
export function useOpenSourceRequests(
  guard: (proceed: () => void) => void,
  open: (file: string) => Promise<unknown>,
  unfold?: () => void
): void {
  const latest = useRef({ guard, open, unfold })
  latest.current = { guard, open, unfold }
  useEffect(
    () =>
      window.toto.onOpenSource?.((request) =>
        latest.current.guard(() => {
          latest.current.unfold?.()
          sourcePassage.set(request)
          void latest.current.open(request.file)
        })
      ),
    []
  )
}
