/**
 * Main-process vocabulary snapshot. Live decode reads the last merged list synchronously.
 * Rebuilds run off the speech window: Listen start, dictation key-down, dictionary and brain
 * writes, correction or entity-bias changes, auth changes, and at most once a minute while
 * a meeting or dictation is active. A failed rebuild keeps the previous list.
 */
import { normalizeAsrVocabulary } from '@shared/asr-vocabulary'
import { accountScope } from './account-settings'
import { requireAuth } from './auth'
import { resolveAsrVocabulary } from './asr-vocabulary'
import { brainWriteGeneration } from './brain/store'
import {
  dictationDictionaryWriteGeneration,
  subscribeDictationDictionaryWrites,
  subscribeDictationKeyDown
} from './features/dictation/dictation-dictionary'
import { scheduleTimeout } from './infra/scheduler/timers'
import { getSettings } from './store'

const REFRESH_MS = 60_000
const FIRST_WAIT_MS = 300

export interface AsrVocabularySnapshotDeps {
  resolve: () => readonly string[] | Promise<readonly string[]>
  now: () => number
  schedule: (run: () => void) => () => void
  brainGeneration: () => number
  dictionaryGeneration: () => number
  signedIn: () => boolean
  /** Whose memory is open: another owner's list is never served. */
  owner?: () => string
  entityBiasOff: () => boolean
  correctionsStamp: () => string
  subscribeDictionary: (listener: () => void) => () => void
  subscribeKeyDown: (listener: () => void) => () => void
}

interface Snapshot {
  owner: string
  stamp: string
  terms: string[]
}

let installed: AsrVocabularySnapshotDeps | null = null
let cache: Snapshot | null = null
let flight: Promise<string[]> | null = null
let meetingOn = false
let dictationUntil = 0
let refreshArmed = false
let cancelRefresh: (() => void) | null = null
let unsubs: Array<() => void> = []

function safeBrainGeneration(): number {
  try {
    return brainWriteGeneration()
  } catch {
    return 0
  }
}

function defaultDeps(): AsrVocabularySnapshotDeps {
  return {
    resolve: () => resolveAsrVocabulary(),
    now: () => Date.now(),
    schedule: (run) => scheduleTimeout(run, REFRESH_MS),
    brainGeneration: safeBrainGeneration,
    dictionaryGeneration: () => dictationDictionaryWriteGeneration(),
    signedIn: () => {
      try {
        return requireAuth() === true
      } catch {
        return false
      }
    },
    owner: () => accountScope() ?? '',
    entityBiasOff: () => {
      try {
        return getSettings().asrEntityBias === false
      } catch {
        return true
      }
    },
    correctionsStamp: () => {
      try {
        const pairs = getSettings().asrCorrections ?? []
        return JSON.stringify(pairs.map((pair) => [pair.from, pair.to]))
      } catch {
        return ''
      }
    },
    subscribeDictionary: (listener) => subscribeDictationDictionaryWrites(listener),
    subscribeKeyDown: (listener) => subscribeDictationKeyDown(listener)
  }
}

function currentOwner(): string {
  return installed?.owner?.() ?? ''
}

/** The cached list, only while it belongs to whoever is signed in now. */
function ownCache(): Snapshot | null {
  return cache && cache.owner === currentOwner() ? cache : null
}

function stamp(): string {
  const deps = installed
  if (!deps) return ''
  return JSON.stringify([
    currentOwner(),
    deps.signedIn() === true,
    deps.entityBiasOff() === true,
    deps.correctionsStamp(),
    deps.brainGeneration(),
    deps.dictionaryGeneration()
  ])
}

function gateClosed(): boolean {
  return !installed || installed.signedIn() !== true || installed.entityBiasOff() === true
}

function merge(base: readonly string[], extra?: readonly string[]): string[] {
  if (!extra || extra.length === 0) return base.slice()
  return normalizeAsrVocabulary([...base, ...extra])
}

function listeningActive(): boolean {
  return meetingOn || (installed !== null && installed.now() < dictationUntil)
}

function disarmRefresh(): void {
  cancelRefresh?.()
  cancelRefresh = null
  refreshArmed = false
}

function armRefresh(): void {
  if (!installed || !listeningActive()) {
    disarmRefresh()
    return
  }
  if (refreshArmed) return
  refreshArmed = true
  cancelRefresh = installed.schedule(() => {
    refreshArmed = false
    if (!installed || !listeningActive()) return
    const current = flight
    armRefresh()
    void (current ?? Promise.resolve()).finally(() => {
      if (listeningActive()) void startFlight()
    })
  })
}

function run(): Promise<string[] | null> {
  const deps = installed
  if (!deps) return Promise.resolve([])
  const stampAtStart = stamp()
  let pending: Promise<readonly string[]>
  try {
    pending = Promise.resolve(deps.resolve())
  } catch {
    pending = Promise.reject(new Error('vocabulary unread'))
  }
  return pending.then(
    (raw) => {
      if (!installed) return []
      const terms = normalizeAsrVocabulary(Array.isArray(raw) ? raw : [])
      if (stamp() !== stampAtStart) return null
      cache = { owner: currentOwner(), stamp: stampAtStart, terms }
      return terms
    },
    () => {
      if (!installed) return []
      const current = stamp()
      // A closed gate must not keep names gathered while the person was signed in.
      if (gateClosed()) {
        const empty: string[] = []
        cache = { owner: currentOwner(), stamp: current, terms: empty }
        return empty
      }
      const kept = ownCache()?.terms ?? []
      cache = { owner: currentOwner(), stamp: current, terms: kept }
      return kept
    }
  )
}

function startFlight(attempt = 0): Promise<string[]> {
  if (flight && attempt === 0) return flight
  let settled!: Promise<string[]>
  const pending = run().then((terms) => {
    if (terms === null && attempt < 2) {
      if (flight === settled) flight = null
      return startFlight(attempt + 1)
    }
    return terms ?? ownCache()?.terms.slice() ?? []
  })
  settled = pending.finally(() => {
    if (flight === settled) flight = null
  })
  flight = settled
  return settled
}

function ensureInstalled(): void {
  if (!installed) installAsrVocabularySnapshot(defaultDeps())
}

/** Install or replace the snapshot. Tests pass deps; production uses the on-device stores. */
export function installAsrVocabularySnapshot(deps?: AsrVocabularySnapshotDeps): void {
  resetAsrVocabularySnapshotForTests()
  installed = deps ?? defaultDeps()
  const stops = [
    installed.subscribeDictionary(() => {
      void startFlight()
    }),
    installed.subscribeKeyDown(() => {
      if (!installed) return
      dictationUntil = installed.now() + REFRESH_MS
      armRefresh()
      if (cache === null || cache.stamp !== stamp()) void startFlight()
    })
  ]
  for (const stop of stops) {
    if (typeof stop === 'function') unsubs.push(stop)
  }
}

/** Drop snapshot state. Tests call this between cases. */
export function resetAsrVocabularySnapshotForTests(): void {
  for (const stop of unsubs) {
    try {
      stop()
    } catch {
      /* reset must not surface a listener error */
    }
  }
  unsubs = []
  disarmRefresh()
  meetingOn = false
  dictationUntil = 0
  cache = null
  flight = null
  installed = null
}

/** Session language pin, or null when settings are missing or the pin is not a string. */
export function currentAsrLanguagePin(): string | null {
  try {
    const value = getSettings().asrLanguage
    return typeof value === 'string' ? value : null
  } catch {
    return null
  }
}

/** The cached list, or null when nothing is ready for the current stamp. */
export function peekAsrVocabulary(extra?: readonly string[]): string[] | null {
  ensureInstalled()
  if (!cache || cache.stamp !== stamp()) return null
  return merge(cache.terms, extra)
}

/**
 * Cached vocabulary for one decode. A miss waits at most 300ms, then uses whatever is ready.
 * Signed out or entity bias off never returns a previous signed-in list.
 */
export async function readAsrVocabularyForDecode(extra?: readonly string[]): Promise<string[]> {
  ensureInstalled()
  const hit = peekAsrVocabulary(extra)
  if (hit !== null) return hit
  const pending = startFlight()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), FIRST_WAIT_MS)
    timer.unref?.()
  })
  try {
    const winner = await Promise.race([pending.then((terms) => terms), timeout])
    if (winner !== 'timeout') return merge(winner, extra)
  } finally {
    if (timer) clearTimeout(timer)
  }
  const late = cache && cache.stamp === stamp() ? merge(cache.terms, extra) : null
  if (late !== null) return late
  if (gateClosed()) return merge([], extra)
  const own = ownCache()
  if (own) return merge(own.terms, extra)
  return merge([], extra)
}

/** Listen started or stopped. The refresh runs only while a meeting is on. */
export function noteMeetingListening(on: boolean): void {
  if (!installed) return
  meetingOn = on
  if (on) {
    void startFlight()
    armRefresh()
    return
  }
  if (!listeningActive()) disarmRefresh()
}

/** Settings or auth changed. The next decode sees the new stamp, or this rebuild if it finishes. */
export function noteAsrVocabularyInputsChanged(): void {
  if (!installed) return
  void startFlight()
}
