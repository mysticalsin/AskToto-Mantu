import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { MeetingSummary, TranscriptLine } from '@shared/ipc'
import { withOwnSections } from '@shared/own-sections'
import { certainOwners } from '@shared/recap-certain-owners'
import { keepGainedOwners, withSavedOwners } from '@shared/recap-saved-owners'
import { recapOwnTitle } from '@shared/mode-recap'
import { useCarefulPass } from './useCarefulPass'
import { recapOwed, recapWritten, takeLandedRecap } from '../../lib/recap-write-coordinator'

/**
 * An in-place recap edit that was saved, paired with the recap text it replaced. `renamed`: only a speaker rename made
 * this copy, so it holds no edit of the person's.
 */
export type EditedRecap = { base: string; text: string; renamed?: boolean }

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

/** Told of each speaker renamed in a saved meeting: the file's name and the name that was replaced. */
export const speakerRenamed = new Set<(file: string, from: string, to: string) => void>()

// A summary written to the file carries owners the text on screen may not have yet.
recapWritten.add(savedLinesChanged.notify)

const namesOf = (lines: readonly TranscriptLine[]): string => JSON.stringify(lines.map((line) => line.name ?? ''))

/** The lines to show: the saved file's once it names speakers differently from the lines already on screen. */
export function namedLines(shown: TranscriptLine[], saved: TranscriptLine[] | undefined): TranscriptLine[] {
  if (!saved?.some((line) => line.name) || namesOf(saved) === namesOf(shown)) return shown
  return saved
}

/** While the person edits, the file is read this often, so owners it gains are on screen when they save. */
const EDITING_READ_MS = 3_000

/** The title and start of the meeting as its file has them. */
type SavedName = { title?: string; startedAt?: number }

type SavedRead = SavedName & {
  file: string
  changed: number
  summary?: string
  recap?: string
  lines?: TranscriptLine[]
}

/**
 * What the page calls its meeting when it sends or exports it: a meeting opened from History by its own name,
 * a saved one by its file's, and before that by the summary's title. `date` is empty until the meeting has one,
 * so mail keeps its short date by the start; `stamp` is what a record or a task carries and is never empty.
 */
export function meetingName(
  opened: { title: string; date: string } | undefined,
  saved: SavedName | undefined,
  summary: string,
  startedAt?: number
): { title?: string; date: string; stamp: string } {
  const date = opened?.date || (saved?.startedAt ? new Date(saved.startedAt).toLocaleString() : '')
  const title = opened ? opened.title : saved?.title || recapOwnTitle(summary) || undefined
  return { title, date, stamp: date || new Date(startedAt ?? Date.now()).toISOString() }
}

/**
 * The summary as the file held it, only while nothing has happened since: a read from before a save, a new summary
 * or a summary being written (no `summary`) would put old owners back.
 */
export function freshSavedRecap(
  read: SavedRead | null,
  file: string | null,
  changed: number,
  summary: string | undefined
): string | undefined {
  const fresh = summary !== undefined && read?.file === file && read.changed === changed && read.summary === summary
  return fresh ? read.recap : undefined
}

const OWED_RECAP_COPY = 'This summary is still being written. You can edit it once it is finished.'

/**
 * What an editor saves, with the owners the file holds now (a name can be given between two reads of the file) and
 * with the person's own sections that the text on screen never showed, as after a summary written again.
 */
export async function draftWithFileOwners(file: string, draft: string, opened: string, shown: string): Promise<string> {
  let held: string | undefined
  try {
    const saved = await window.toto.recallRead(file)
    if (saved?.ok) held = saved.recap
  } catch {
    /* the owners on screen are used */
  }
  return withOwnSections(held ?? '', keepGainedOwners(draft, opened, withSavedOwners(shown, held)), opened)
}

/**
 * The text in an open editor after the file renamed voice `from` to `to`. A line the file still holds as it is (a
 * quote) is left; every other line takes the new name, so saving does not write the old one back.
 */
function renamedInEditor(text: string, saved: string, from: string, to: string): string {
  if (!/^Speaker \d+$/.test(from)) return text // the file renames a numbered voice only
  const held = new Set(saved.split('\n'))
  const label = new RegExp(`\\b(?:Them|Speaker) \\(${from}\\)|\\b${from}(?!\\d)`, 'g')
  return text
    .split('\n')
    .map((line) => (held.has(line) ? line : line.replace(label, () => to)))
    .join('\n')
}

/**
 * Keeps the summary on screen (`shown`, made from the text `base`) in step with its file. A speaker renamed in the file
 * is renamed in its summary too, so the page takes that text, and `follow` changes an open editor the same way. While the summary is still being written
 * after the meeting was left, this gives what to say: nothing may be edited from the cut copy on screen, and once it
 * has landed `reopen` reads the meeting again.
 */
export function useOwedRecap(
  savedPath: string | null | undefined,
  reopen: ((file: string) => void) | false | undefined,
  shown: string,
  base: string | undefined,
  setEdited: (change: (held: EditedRecap | null) => EditedRecap) => void,
  onSaved: ((text: string, edited?: boolean) => void) | undefined,
  follow: (change: (text: string) => string) => void
): string | undefined {
  const page = useRef({ shown, base, setEdited, onSaved, follow })
  page.current = { shown, base, setEdited, onSaved, follow }
  useEffect(() => {
    const file = savedPath?.split(/[\\/]/).pop()
    if (!file) return
    let open = true
    const take = async (renamed: string, from: string, to: string): Promise<void> => {
      if (renamed !== file || !page.current.shown.includes(from)) return
      const saved = await window.toto.recallRead(file).catch(() => null)
      if (!open || !saved?.ok || !saved.recap) return
      const text = certainOwners(saved.recap, [])
      if (text === page.current.shown) return
      page.current.follow((open) => renamedInEditor(open, text, from, to))
      const base = page.current.base ?? ''
      // A rename is not an edit of the notes: regenerating asks only if the person had edited them before.
      page.current.setEdited((held) => ({ base, text, renamed: !held || held.renamed }))
      page.current.onSaved?.(text, false)
    }
    speakerRenamed.add(take)
    return () => {
      open = false
      speakerRenamed.delete(take)
    }
  }, [savedPath])
  useSyncExternalStore(savedLinesChanged.subscribe, savedLinesChanged.get, savedLinesChanged.get)
  const owed = recapOwed(savedPath)
  useEffect(() => {
    if (!owed && savedPath && reopen && takeLandedRecap(savedPath)) reopen(savedPath)
  }, [owed, savedPath, reopen])
  return owed ? OWED_RECAP_COPY : undefined
}

/** The newest saved meetings, for the list at the foot of the Review. */
export function useRecentMeetings(savedPath: string | null | undefined): MeetingSummary[] {
  const [recent, setRecent] = useState<MeetingSummary[]>([])
  useEffect(() => {
    // Keyed on savedPath (not just mount): the meeting's own async save lands AFTER this screen mounts,
    // so a mount-only fetch never includes the meeting you just finished. Re-fetch when the save resolves.
    let cancelled = false
    window.toto
      .recallList()
      .then((list) => {
        if (!cancelled) setRecent(list.slice(0, 20))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [savedPath])
  return recent
}

/** The careful pass, then the names the saved meeting has gained since. `recap` is the summary on screen. */
export function useReviewLines(
  savedPath: string | null | undefined,
  liveLines: TranscriptLine[],
  editing?: boolean,
  recap?: { streaming?: boolean; text?: string } | null
): {
  note: string | null
  lines: TranscriptLine[]
  better: TranscriptLine[] | undefined
  savedRecap?: string
  savedName?: SavedName
} {
  const careful = useCarefulPass(savedPath, liveLines)
  const summary = recap?.streaming ? undefined : recap?.text
  const changed = useSyncExternalStore(savedLinesChanged.subscribe, savedLinesChanged.get, savedLinesChanged.get)
  const [read, setRead] = useState<SavedRead | null>(null)
  const file = savedPath ? (savedPath.split(/[\\/]/).pop() ?? null) : null

  const readSaved = useCallback(async (): Promise<void> => {
    if (!file) return
    try {
      const saved = await window.toto?.recallRead(file)
      if (!saved?.ok || !saved.lines) return
      const { title, startedAt, recap: held, lines } = saved
      setRead({ file, changed, summary, title, startedAt, recap: held, lines })
    } catch {
      /* quiet: the lines on screen stay */
    }
  }, [file, changed, summary])

  useEffect(() => {
    // At once for the meeting's title (or a rename), then a few more looks for names and stop.
    const timers = [0, ...NAME_READ_DELAYS_MS].map((delay) => setTimeout(() => void readSaved(), delay))
    return () => {
      for (const timer of timers) clearTimeout(timer)
    }
  }, [readSaved, changed, careful.better])

  useEffect(() => {
    if (!editing) return
    void readSaved()
    const timer = setInterval(() => void readSaved(), EDITING_READ_MS)
    return () => clearInterval(timer)
  }, [editing, readSaved])

  const current = read && read.file === file ? read : undefined
  const lines = namedLines(careful.lines, current?.lines)
  const better = lines === careful.lines ? careful.better : lines
  const savedRecap = freshSavedRecap(read, file, changed, summary)
  return { note: careful.note, lines, better, savedRecap, savedName: current }
}
