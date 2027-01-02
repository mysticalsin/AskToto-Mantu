import { useState } from 'react'

/** Where builds before 2.22 kept the scratchpad. A note in it does not say which meeting it was written in. */
const KEY = 'metis.coach.scratchpad'

function stored(): string[] {
  try {
    const list: unknown = JSON.parse(window.localStorage?.getItem(KEY) ?? '[]')
    return Array.isArray(list) ? list.filter((note) => typeof note === 'string' && note.trim() !== '') : []
  } catch {
    return []
  }
}

/** Notes of earlier versions: they stay in the pad, apart from the meeting's own, until the person removes them. */
export function useEarlierNotes(): { earlier: string[]; onRemoveEarlier: (index: number) => void } {
  const [earlier, setEarlier] = useState(stored)
  const onRemoveEarlier = (index: number): void => {
    const rest = earlier.filter((_, i) => i !== index)
    try {
      if (rest.length > 0) window.localStorage.setItem(KEY, JSON.stringify(rest))
      else window.localStorage.removeItem(KEY)
      setEarlier(rest)
    } catch {
      // The note is still stored, so it stays on screen too.
    }
  }
  return { earlier, onRemoveEarlier }
}
