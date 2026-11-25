import { useCallback, useEffect, useRef } from 'react'
import {
  isListenRightsNotice,
  rememberRights,
  runPendingStart,
  startUnlessRightsOff,
  type RightsEntry,
  type RightsStartMemory
} from './listen-preflight'

/**
 * Which Listen entry point (the button, New meeting, Resume) the rights notice refused, so the grant resumes THAT one.
 * The memory is dropped as soon as the rights notice is dismissed or replaced by another message.
 */
export function useRightsStart(notice: string | null, setNotice: (message: string | null) => void) {
  const ref = useRef<RightsStartMemory>({ current: null })
  useEffect(() => {
    if (!isListenRightsNotice(notice)) ref.current.current = null
  }, [notice])
  const refuseTo = useCallback((entry: RightsEntry) => rememberRights(ref.current, entry, setNotice), [setNotice])
  const runPending = useCallback(
    (handlers: Record<RightsEntry, () => void>, listening: boolean) =>
      runPendingStart(ref.current, handlers, listening),
    []
  )
  /** Start through the rights preflight; a refusal posts the rights notice and remembers `entry`. */
  const start = useCallback(
    (entry: RightsEntry, source: string | undefined, run: () => void) =>
      startUnlessRightsOff(source, refuseTo(entry), run),
    [refuseTo]
  )
  return { refuseTo, runPending, start }
}
