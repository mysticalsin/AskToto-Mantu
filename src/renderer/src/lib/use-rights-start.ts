import { useCallback, useEffect, useRef, useState } from 'react'
import {
  createMicOnlyOnce,
  isListenRightsNotice,
  micOnlyRefusal,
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
export function useRightsStart(
  notice: string | null,
  setNotice: (message: string | null) => void,
  settings?: Parameters<typeof micOnlyRefusal>[0]
) {
  const saved = useRef(settings)
  saved.current = settings
  const ref = useRef<RightsStartMemory>({ current: null })
  useEffect(() => {
    if (!isListenRightsNotice(notice)) ref.current.current = null
  }, [notice])
  const refuseTo = useCallback((entry: RightsEntry) => rememberRights(ref.current, entry, setNotice), [setNotice])
  const [micOnly] = useState(() => createMicOnlyOnce())
  const runPending = useCallback(
    (handlers: Record<RightsEntry, () => void>, listening: boolean, withMicOnly?: boolean) => {
      const refused = withMicOnly ? micOnlyRefusal(saved.current) : null
      if (refused) return setNotice(refused)
      if (withMicOnly) micOnly.arm()
      ref.current.at = undefined // this runs from a press: an old refusal does not count as abandoned
      runPendingStart(ref.current, handlers, listening)
    },
    [micOnly, setNotice]
  )
  /** Start through the rights preflight; a refusal posts the rights notice and remembers `entry`. */
  const start = useCallback(
    (entry: RightsEntry, source: string | undefined, run: () => void) =>
      startUnlessRightsOff(micOnly.sourceFor(source), refuseTo(entry), run),
    [micOnly, refuseTo]
  )
  const { sourceFor, startSource, spend } = micOnly
  return { refuseTo, runPending, start, sourceFor, startSource, spend }
}
