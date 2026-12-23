import { useEffect, useState, useSyncExternalStore } from 'react'
import type { TranscriptLine } from '@shared/ipc'
import { useCarefulPass } from './useCarefulPass'
import { recapWritten } from '../../lib/recap-write-coordinator'

/** Names reach a saved meeting after Stop (voices are told apart then, sometimes minutes later). */
export const NAME_READ_DELAYS_MS = [3_000, 10_000, 30_000, 60_000, 120_000, 300_000, 900_000, 1_800_000]

let version = 0
const listeners = new Set<() => void>()
/** Said after the person renamed a speaker, so the Review on screen reads the file again at once. */
export const savedLinesChanged = {
  notify: (): void => {
    version++
    for (const listener of [...listeners]) listener()
  },
  get: (): number => version,
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
}

// A summary written to the file carries owners the text on screen may not have yet.
recapWritten.add(savedLinesChanged.notify)

const namesOf = (lines: readonly TranscriptLine[]): string => JSON.stringify(lines.map((line) => line.name ?? ''))

/** The lines to show: the saved file's once it names speakers differently from the lines already on screen. */
export function namedLines(shown: TranscriptLine[], saved: TranscriptLine[] | undefined): TranscriptLine[] {
  if (!saved?.some((line) => line.name) || namesOf(saved) === namesOf(shown)) return shown
  return saved
}

/** The careful pass, then the names the saved meeting has gained since. */
export function useReviewLines(
  savedPath: string | null | undefined,
  liveLines: TranscriptLine[]
): { note: string | null; lines: TranscriptLine[]; better: TranscriptLine[] | undefined; savedRecap?: string } {
  const careful = useCarefulPass(savedPath, liveLines)
  const changed = useSyncExternalStore(savedLinesChanged.subscribe, savedLinesChanged.get, savedLinesChanged.get)
  const [read, setRead] = useState<{ file: string; lines: TranscriptLine[]; recap?: string } | null>(null)
  const file = savedPath ? (savedPath.split(/[\\/]/).pop() ?? null) : null

  useEffect(() => {
    setRead(null)
    if (!file) return
    let cancelled = false
    const readSaved = async (): Promise<void> => {
      try {
        const saved = await window.toto?.recallRead(file)
        if (!cancelled && saved?.ok && saved.lines) setRead({ file, lines: saved.lines, recap: saved.recap })
      } catch {
        /* quiet: the lines on screen stay */
      }
    }
    // A rename is already in the file; otherwise wait, then look a few times and stop.
    const delays = changed ? [0, ...NAME_READ_DELAYS_MS] : NAME_READ_DELAYS_MS
    const timers = delays.map((delay) => setTimeout(() => void readSaved(), delay))
    return () => {
      cancelled = true
      for (const timer of timers) clearTimeout(timer)
    }
  }, [file, changed, careful.better])

  const current = read && read.file === file ? read : undefined
  const lines = namedLines(careful.lines, current?.lines)
  const better = lines === careful.lines ? careful.better : lines
  return { note: careful.note, lines, better, savedRecap: current?.recap }
}
