import { useSyncExternalStore } from 'react'
import { BUILTIN_MODE_LABELS, type BuiltinMode } from '@shared/ipc'

/**
 * The conversation mode in effect right now. A request reads it at the moment the person presses or sends, so the
 * answer carries the mode it was asked in (AnswerState.modeId) even if the mode changes before it completes.
 */
let active = ''
const listeners = new Set<() => void>()

export function setActiveMode(mode: string): void {
  if (mode === active) return
  active = mode
  for (const listener of listeners) listener()
}

export function getActiveMode(): string {
  return active
}

export function useActiveMode(): string {
  return useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange)
      return () => void listeners.delete(onChange)
    },
    getActiveMode,
    getActiveMode
  )
}

/** The mode name to show on an answer that was asked in a different mode than the one now selected, else null. */
export function otherModeLabel(answerMode: string | undefined, currentMode: string): string | null {
  if (!answerMode || !currentMode || answerMode === currentMode) return null
  return Object.hasOwn(BUILTIN_MODE_LABELS, answerMode) ? BUILTIN_MODE_LABELS[answerMode as BuiltinMode] : answerMode
}
