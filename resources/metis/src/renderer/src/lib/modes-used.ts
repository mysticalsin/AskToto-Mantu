import { useCallback, useEffect, useRef, type MutableRefObject } from 'react'
import { CONVERSATION_MODES, type BuiltinMode } from '@shared/ipc'
import { classifyMeetingMode } from '@shared/meeting-mode'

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
 * The recap layout for a saved meeting. A specific stored mode wins. General and Meeting yield to a title
 * that names a kept mode. A custom id uses the generic layout. Nothing when the meeting recorded no mode.
 */
export function savedRecapMode(meetingMode: string | undefined, title?: string): BuiltinMode | undefined {
  if (!meetingMode) return undefined
  const id = classifyMeetingMode({ mode: meetingMode, title }).mode
  return (CONVERSATION_MODES as readonly string[]).includes(id) ? (id as BuiltinMode) : 'general'
}

/** The mode a live meeting shows. A specific stored mode wins. General and Meeting yield to the title. */
export function classifiedLiveMode(mode: string | undefined, title?: string): string {
  return classifyMeetingMode({ mode, title }).mode
}
