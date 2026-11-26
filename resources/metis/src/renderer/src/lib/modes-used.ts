import { useCallback, useEffect, useRef, type MutableRefObject } from 'react'
import { CONVERSATION_MODES, type BuiltinMode } from '@shared/ipc'

const KEEP_MEETINGS = 8

/**
 * Which modes a meeting used, in order of first use. The mode in effect when a meeting starts is the first entry;
 * every later switch appends. Keyed by the meeting's start so a save of an earlier meeting (a "New meeting" exit
 * path) still gets its own list.
 */
export function createModesUsed(): {
  note(mode: string, meetingStart: number): void
  list(mode: string, meetingStart: number): string[]
} {
  const byMeeting = new Map<number, string[]>()
  let last: string | undefined
  const note = (mode: string, meetingStart: number): void => {
    let modes = byMeeting.get(meetingStart)
    if (!modes) {
      // A meeting first seen at a switch was running in the previous mode until now.
      modes = last !== undefined && last !== mode ? [last] : []
      byMeeting.set(meetingStart, modes)
      for (const old of [...byMeeting.keys()].slice(0, -KEEP_MEETINGS)) byMeeting.delete(old)
    }
    if (!modes.includes(mode)) modes.push(mode)
    last = mode
  }
  return {
    note,
    list(mode, meetingStart) {
      if (!byMeeting.has(meetingStart)) note(mode, meetingStart)
      return [...(byMeeting.get(meetingStart) ?? [mode])]
    }
  }
}

/** Tracks the modes used during the current meeting; returns the list to save for a given meeting start. */
export function useModesUsed(mode: string, meetingStart: MutableRefObject<number>): (started: number) => string[] {
  const tracker = useRef(createModesUsed())
  useEffect(() => tracker.current.note(mode, meetingStart.current), [mode, meetingStart])
  return useCallback((started: number) => tracker.current.list(mode, started), [mode])
}

/**
 * The recap layout mode for a saved meeting: its own built-in mode, `general` (the generic layout) for a custom one,
 * and nothing when the meeting recorded no mode. Never a value the AskStart schema would reject.
 */
export function savedRecapMode(meetingMode: string | undefined): BuiltinMode | undefined {
  if (!meetingMode) return undefined
  return (CONVERSATION_MODES as readonly string[]).includes(meetingMode) ? (meetingMode as BuiltinMode) : 'general'
}
