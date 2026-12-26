import {
  BRAIN_LAYOUT_INCOMPLETE,
  BRAIN_REORGANIZE_FAILED,
  BRAIN_RESTORE_FAILED,
  BRAIN_STATUS_UNREAD,
  type BrainStructureView
} from '@shared/brain-structure'

export interface BrainLine {
  line: string
  ok: boolean
  items: string[]
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function cleanItems(items: unknown): string[] {
  if (!Array.isArray(items)) return []
  const clean: string[] = []
  for (const item of items) {
    if (typeof item !== 'string') continue
    const next = item.replace(/[\r\n]/g, ' ').replace(/\s+/g, ' ').trim()
    if (!next) continue
    clean.push(next)
    if (clean.length === 30) break
  }
  return clean
}

function actionFailure(op: 'restore' | 'reorganize'): string {
  const lead = op === 'restore' ? BRAIN_RESTORE_FAILED : BRAIN_REORGANIZE_FAILED
  return `${lead} ${BRAIN_LAYOUT_INCOMPLETE}`
}

/** The line to show once a Reorganize or Restore call has settled or failed. */
export function brainLineAfterAction(
  op: 'restore' | 'reorganize',
  view: BrainStructureView | null | undefined
): BrainLine {
  const line = text(view?.line)
  if (!view || view.ok === false) {
    return { ok: false, line: line && line !== 'Organized' ? line : actionFailure(op), items: [] }
  }
  return { ok: true, line: line || 'Organized', items: cleanItems(view.items) }
}

/** The line from a status poll. A blank failure is still a failure. */
export function brainLineAfterRead(view: BrainStructureView): BrainLine {
  const line = text(view.line)
  if (view.ok === false) {
    return { ok: false, line: line && line !== 'Organized' ? line : BRAIN_STATUS_UNREAD, items: [] }
  }
  return { ok: true, line: line || 'Organized', items: cleanItems(view.items) }
}

export function brainLineAfterReadFailure(): BrainLine {
  return { ok: false, line: BRAIN_STATUS_UNREAD, items: [] }
}

/** A status poll is stale once a layout action settles after the poll was sent. */
export function brainPollCurrent(sent: number, current: number): boolean {
  return sent === current
}

/** A poll must not erase a job that has not settled, unless it is progress or a failure. */
export function shouldApplyBrainStatus(view: BrainStructureView, actionPending: boolean): boolean {
  if (!actionPending) return true
  if (view.ok === false) return true
  return text(view.progress).length > 0
}

/** The layout line last painted in Settings. It survives leaving the Intelligence tab. */
export interface LayoutSnap {
  line: string
  ok: boolean
  busy: boolean
}

const INITIAL_LAYOUT: LayoutSnap = { line: 'Organized', ok: true, busy: false }

let layoutSnap: LayoutSnap = { line: INITIAL_LAYOUT.line, ok: INITIAL_LAYOUT.ok, busy: INITIAL_LAYOUT.busy }

/** A copy of the remembered layout line. Mutating it does not change the next read. */
export function layoutSnapshot(): LayoutSnap {
  return { line: layoutSnap.line, ok: layoutSnap.ok, busy: layoutSnap.busy }
}

/** Replaces the remembered layout line. Later edits to `next` are ignored. */
export function layoutRemember(next: LayoutSnap): void {
  layoutSnap = { line: next.line, ok: next.ok, busy: next.busy }
}
