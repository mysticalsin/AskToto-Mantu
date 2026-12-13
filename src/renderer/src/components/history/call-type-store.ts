import { useSyncExternalStore } from 'react'
import type { CatalogCategory } from '@shared/call-type-catalog'
import type { CallTypeListItem, CallTypeListResult } from '@shared/call-type-ipc'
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
  /** Types the user chose that the list does not carry yet: main drops the row while it re-extracts the meeting. */
  pending?: Readonly<Record<string, CallTypeListItem>>
}

export interface UndoOffer {
  file: string
  previous: string
}

const EMPTY: CallTypeSnapshot = { map: {}, busy: new Set(), errors: {}, notes: {} }
let snapshot: CallTypeSnapshot = EMPTY
const listeners = new Set<() => void>()

function sameCallTypeItem(a: CallTypeListItem | undefined, b: CallTypeListItem | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.category === b.category &&
    a.subtype === b.subtype &&
    a.source === b.source &&
    a.needsClassification === b.needsClassification &&
    a.title === b.title &&
    a.date === b.date
  )
}

function sameCallTypeRecord(
  a: Readonly<Record<string, CallTypeListItem>> | undefined,
  b: Readonly<Record<string, CallTypeListItem>> | undefined
): boolean {
  if (a === b) return true
  const aKeys = a ? Object.keys(a) : []
  const bKeys = b ? Object.keys(b) : []
  if (aKeys.length !== bKeys.length) return false
  for (const k of aKeys) {
    if (!b || !Object.prototype.hasOwnProperty.call(b, k) || !sameCallTypeItem(a![k], b[k])) return false
  }
  return true
}

function sameStringRecord(a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean {
  if (a === b) return true
  const aKeys = Object.keys(a)
  const bKeys = Object.keys(b)
  if (aKeys.length !== bKeys.length) return false
  for (const k of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, k) || a[k] !== b[k]) return false
  }
  return true
}

function sameStringSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a === b) return true
  if (a.size !== b.size) return false
  for (const v of a) {
    if (!b.has(v)) return false
  }
  return true
}

function sameUndo(a: UndoOffer | null | undefined, b: UndoOffer | null | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return !a && !b
  return a.file === b.file && a.previous === b.previous
}

function sameSnapshot(a: CallTypeSnapshot, b: CallTypeSnapshot): boolean {
  return (
    sameCallTypeRecord(a.map, b.map) &&
    sameStringSet(a.busy, b.busy) &&
    sameStringRecord(a.errors, b.errors) &&
    sameStringRecord(a.notes, b.notes) &&
    sameUndo(a.undo, b.undo) &&
    sameCallTypeRecord(a.pending, b.pending)
  )
}

function publish(next: Partial<CallTypeSnapshot>): void {
  const candidate: CallTypeSnapshot = { ...snapshot, ...next }
  if (sameSnapshot(snapshot, candidate)) return
  snapshot = candidate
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
    publish(withPending(await window.toto.callTypeList(), snapshot.pending ?? {}))
  } catch {
    /* keep the last list; a failed read must not blank the labels */
  }
}

/** The list, plus every choice it does not carry yet. A choice the list now carries is done, whatever the list says. */
function withPending(
  list: CallTypeListResult,
  chosen: Readonly<Record<string, CallTypeListItem>>
): Pick<CallTypeSnapshot, 'map' | 'pending'> {
  const map: CallTypeListResult = { ...list }
  const pending: Record<string, CallTypeListItem> = {}
  for (const [file, item] of Object.entries(chosen)) {
    if (list[file]) continue
    map[file] = item
    pending[file] = item
  }
  return { map, pending }
}

/** What the chip shows for a label main has just accepted; `value` comes from the menu's closed vocabulary. */
function chosenItem(value: string): CallTypeListItem {
  const [category, subtype] = value.split('/') as [CatalogCategory, string?]
  return { category, ...(subtype ? { subtype } : {}), source: 'user' }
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
  let chosen: CallTypeListItem | null = null
  try {
    const r = await window.toto.callTypeSet(file, value)
    if (!r.ok) error = r.error
    else {
      // A changed row leaves the list until the meeting is extracted again; show the choice meanwhile.
      if (r.changed) chosen = chosenItem(value)
      if (r.deferred) note = 'Saved. It will update when your AI provider is ready.'
    }
  } catch {
    error = 'Could not change the call type.'
  }
  const busy = new Set(snapshot.busy)
  busy.delete(file)
  publish({
    busy,
    errors: error ? { ...snapshot.errors, [file]: error } : snapshot.errors,
    notes: note ? { ...snapshot.notes, [file]: note } : snapshot.notes,
    ...(chosen ? { map: { ...snapshot.map, [file]: chosen }, pending: { ...snapshot.pending, [file]: chosen } } : {})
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
