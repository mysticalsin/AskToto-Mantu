import { useSyncExternalStore } from 'react'
import type { CallTypeListResult } from '@shared/call-type-ipc'
import { currentValue } from '@shared/call-type-menu'

/**
 * One shared copy of every meeting's call type for the overlay, fed by `window.toto.callTypeList()`. Rows read it
 * through `useCallTypes`; whoever owns a list starts the refresh with `refreshCallTypes` (and `changeCallType` after
 * an edit). It holds labels only: never a title, a transcript or an address.
 */
export interface CallTypeSnapshot {
  map: CallTypeListResult
  /** Files with a change in flight. */
  busy: ReadonlySet<string>
  /** A short, user-facing failure per file. */
  errors: Readonly<Record<string, string>>
  /** True when the brain says re-extraction will wait for an AI provider. */
  notes: Readonly<Record<string, string>>
  /** After a meeting is marked Personal: the type it had, so one click can put it back (S4). */
  undo?: UndoOffer | null
}

export interface UndoOffer {
  file: string
  previous: string
}

const EMPTY: CallTypeSnapshot = { map: {}, busy: new Set(), errors: {}, notes: {} }
let snapshot: CallTypeSnapshot = EMPTY
const listeners = new Set<() => void>()

function publish(next: Partial<CallTypeSnapshot>): void {
  snapshot = { ...snapshot, ...next }
  for (const l of listeners) l()
}

export function subscribeCallTypes(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export const getCallTypes = (): CallTypeSnapshot => snapshot
export const useCallTypes = (): CallTypeSnapshot => useSyncExternalStore(subscribeCallTypes, getCallTypes, getCallTypes)

/** Test seam. */
export function resetCallTypes(next: CallTypeSnapshot = EMPTY): void {
  snapshot = next
}

export async function refreshCallTypes(): Promise<void> {
  try {
    const map = await window.toto.callTypeList()
    publish({ map })
  } catch {
    /* keep the last list; a failed read must not blank the labels */
  }
}

/** Sets a call type, then re-reads the list. Returns the user-facing error, or null on success. */
export async function changeCallType(file: string, value: string): Promise<string | null> {
  // Marking a meeting Personal removes what was derived from it, so offer the way back before anything else changes.
  const previous = currentValue(snapshot.map[file])
  publish({
    busy: new Set(snapshot.busy).add(file),
    errors: withoutKey(snapshot.errors, file),
    notes: withoutKey(snapshot.notes, file)
  })
  let error: string | null = null
  let note: string | null = null
  try {
    const r = await window.toto.callTypeSet(file, value)
    if (!r.ok) error = r.error
    else if (r.deferred) note = 'Saved. It will update when your AI provider is ready.'
  } catch {
    error = 'Could not change the call type.'
  }
  const busy = new Set(snapshot.busy)
  busy.delete(file)
  publish({
    busy,
    errors: error ? { ...snapshot.errors, [file]: error } : snapshot.errors,
    notes: note ? { ...snapshot.notes, [file]: note } : snapshot.notes
  })
  if (!error && value === 'personal' && previous && previous !== 'personal') publish({ undo: { file, previous } })
  else if (snapshot.undo?.file === file) publish({ undo: null })
  await refreshCallTypes()
  return error
}

export function dismissCallTypeUndo(): void {
  if (snapshot.undo) publish({ undo: null })
}

/** Puts back the type a meeting had before it was marked Personal; the brain re-extracts it under that type. */
export async function undoCallType(): Promise<string | null> {
  const offer = snapshot.undo
  if (!offer) return null
  publish({ undo: null })
  return changeCallType(offer.file, offer.previous)
}

function withoutKey<T>(rec: Readonly<Record<string, T>>, key: string): Record<string, T> {
  const { [key]: _drop, ...rest } = rec
  return rest
}
