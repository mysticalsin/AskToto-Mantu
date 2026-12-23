import { useCallback, useEffect, useRef, useState } from 'react'
import {
  createMicOnlyOnce,
  isListenRightsNotice,
  micOnlyBarred,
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
  settings?: Parameters<typeof micOnlyBarred>[0]
) {
  const ref = useRef<RightsStartMemory>({ current: null })
  useEffect(() => {
    if (!isListenRightsNotice(notice)) ref.current.current = null
  }, [notice])
  const refuseTo = useCallback((entry: RightsEntry) => rememberRights(ref.current, entry, setNotice), [setNotice])
  const [micOnly] = useState(() => createMicOnlyOnce())
  const runPending = useCallback(
    (handlers: Record<RightsEntry, () => void>, listening: boolean, withMicOnly?: boolean) => {
      if (withMicOnly) micOnly.arm()
      ref.current.at = undefined // this runs from a press: an old refusal does not count as abandoned
      runPendingStart(ref.current, handlers, listening)
    },
    [micOnly]
  )
  /** Start through the rights preflight; a refusal posts the rights notice and remembers `entry`. */
  const start = useCallback(
    (entry: RightsEntry, source: string | undefined, run: () => void) =>
      startUnlessRightsOff(micOnly.sourceFor(source), refuseTo(entry), run),
    [micOnly, refuseTo]
  )
  const { sourceFor, forMeeting, spend, disarm } = micOnly
  return { refuseTo, runPending, start, sourceFor, forMeeting, spend, disarm, micBarred: micOnlyBarred(settings) }
}
