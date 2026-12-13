import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { WhisperDeviceTierState } from '@shared/whisper-device-tier'

const POLL_INTERVAL_MS = 600
const INITIAL_POLL_DELAY_MS = 150

type TierStateBridge = () => Promise<WhisperDeviceTierState>
type TierStateWithOptionalS1 = WhisperDeviceTierState & {
  s1Mini?: { status?: string }
}

let snapshot: WhisperDeviceTierState | null = null
let trackedBridge: TierStateBridge | null = null
let inFlight: Promise<WhisperDeviceTierState | null> | null = null
let pollTimer: ReturnType<typeof setInterval> | null = null
let kickTimer: ReturnType<typeof setTimeout> | null = null
let kickArmedForBusy = false
let windowListenersAttached = false

const listeners = new Set<() => void>()
const busyTokens = new Set<string>()

function getBridgeFn(): TierStateBridge | null {
  if (typeof window === 'undefined') return null
  const fn = window.toto?.whisperTierState
  return typeof fn === 'function' ? fn : null
}

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.hidden === true
}

function isAnySpeechModelBusy(state: WhisperDeviceTierState | null): boolean {
  if (busyTokens.size > 0) return true
  if (!state) return false
  const ext = state as TierStateWithOptionalS1
  return (
    state.status === 'downloading' ||
    state.cohere?.status === 'downloading' ||
    state.voxtral?.status === 'downloading' ||
    ext.s1Mini?.status === 'downloading'
  )
}

function emit(): void {
  for (const listener of listeners) listener()
}

function stopPolling(): void {
  if (pollTimer !== null) {
    clearInterval(pollTimer)
    pollTimer = null
  }
  if (kickTimer !== null) {
    clearTimeout(kickTimer)
    kickTimer = null
  }
  kickArmedForBusy = false
}

function updatePolling(): void {
  const fn = getBridgeFn()
  if (listeners.size === 0 || !fn || isDocumentHidden() || !isAnySpeechModelBusy(snapshot)) {
    stopPolling()
    return
  }
  if (busyTokens.size > 0 && !kickArmedForBusy) {
    kickArmedForBusy = true
    kickTimer = setTimeout(() => {
      kickTimer = null
      void refreshSpeechTierState()
      dispatchSpeechTierChanged()
    }, INITIAL_POLL_DELAY_MS)
  }
  if (pollTimer === null) {
    pollTimer = setInterval(() => {
      if (isDocumentHidden()) {
        stopPolling()
        return
      }
      void refreshSpeechTierState()
    }, POLL_INTERVAL_MS)
  }
}

function syncBridgeIdentity(): void {
  const current = getBridgeFn()
  if (current === trackedBridge) return
  trackedBridge = current
  snapshot = null
  inFlight = null
  busyTokens.clear()
  stopPolling()
}

function onVisibilityChange(): void {
  if (isDocumentHidden()) {
    stopPolling()
    return
  }
  if (listeners.size > 0 && isAnySpeechModelBusy(snapshot)) {
    void refreshSpeechTierState()
    updatePolling()
  }
}

function onExternalTierChanged(): void {
  if (listeners.size > 0) {
    void refreshSpeechTierState()
  }
}

function attachGlobalListeners(): void {
  if (windowListenersAttached) return
  windowListenersAttached = true
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onVisibilityChange)
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('metis:speech-tier-changed', onExternalTierChanged)
  }
}

function detachGlobalListeners(): void {
  if (!windowListenersAttached) return
  windowListenersAttached = false
  if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
    document.removeEventListener('visibilitychange', onVisibilityChange)
  }
  if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
    window.removeEventListener('metis:speech-tier-changed', onExternalTierChanged)
  }
}

function subscribe(listener: () => void): () => void {
  syncBridgeIdentity()
  const wasEmpty = listeners.size === 0
  listeners.add(listener)
  if (wasEmpty) {
    attachGlobalListeners()
    if (getBridgeFn()) {
      void refreshSpeechTierState()
    }
  }
  updatePolling()
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      stopPolling()
      detachGlobalListeners()
      snapshot = null
      inFlight = null
      busyTokens.clear()
    }
  }
}

function getSnapshot(): WhisperDeviceTierState | null {
  syncBridgeIdentity()
  return snapshot
}

function getServerSnapshot(): WhisperDeviceTierState | null {
  return null
}

/** Dispatches the legacy window event so any external listener outside this store stays synchronized. */
export function dispatchSpeechTierChanged(): void {
  if (
    typeof window !== 'undefined' &&
    typeof window.dispatchEvent === 'function' &&
    typeof CustomEvent === 'function'
  ) {
    window.dispatchEvent(new CustomEvent('metis:speech-tier-changed'))
  }
}

/**
 * Publishes an updated speech tier state returned by an install/remove action directly into the shared store
 * so every mounted speech card updates immediately without waiting for another IPC round-trip.
 */
export function publishSpeechTierState(next: Partial<WhisperDeviceTierState> | null | undefined): void {
  syncBridgeIdentity()
  if (!next) return
  const merged: WhisperDeviceTierState =
    snapshot && typeof next.status !== 'string'
      ? { ...snapshot, ...next }
      : ({ ...(snapshot ?? {}), ...next } as WhisperDeviceTierState)
  snapshot = merged
  emit()
  updatePolling()
}

/**
 * Marks a speech model action (install/remove) as in-flight so the shared store starts live progress
 * polling immediately and stops cleanly when the action settles.
 */
export function setSpeechTierBusy(token: string, busy: boolean): void {
  syncBridgeIdentity()
  if (busy) {
    busyTokens.add(token)
  } else {
    busyTokens.delete(token)
    if (busyTokens.size === 0) kickArmedForBusy = false
  }
  updatePolling()
}

/**
 * Fetches the combined speech tier state with single-flight coalescing so concurrent mounts and polls
 * share one IPC call.
 */
export function refreshSpeechTierState(): Promise<WhisperDeviceTierState | null> {
  syncBridgeIdentity()
  const fn = getBridgeFn()
  if (!fn) return Promise.resolve(null)
  if (inFlight) return inFlight

  const activeFn = fn
  const task = Promise.resolve()
    .then(() => activeFn())
    .then((next) => {
      if (getBridgeFn() !== activeFn) return null
      snapshot = next ?? null
      emit()
      updatePolling()
      return snapshot
    })
    .catch(() => {
      if (getBridgeFn() !== activeFn) return null
      updatePolling()
      return snapshot
    })
    .finally(() => {
      if (inFlight === task) inFlight = null
    })

  inFlight = task
  return task
}

/**
 * Shared reactive subscription to the combined speech tier state (`whisper`, `cohere`, `voxtral`, `s1Mini`).
 * Uses `useSyncExternalStore` in React (browser + SSR) with a deterministic hook fallback for node test harnesses
 * that mock `useState`/`useEffect` without mocking `useSyncExternalStore`.
 */
export function useSpeechTierState(): WhisperDeviceTierState | null {
  try {
    return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
  } catch {
    const [, setTick] = useState(0)
    const current = getSnapshot()
    const snapRef = useRef<WhisperDeviceTierState | null>(current)
    snapRef.current = current
    useEffect(() => {
      const check = (): void => {
        const next = getSnapshot()
        if (!Object.is(snapRef.current, next)) {
          snapRef.current = next
          setTick((n) => n + 1)
        }
      }
      const unsub = subscribe(check)
      check()
      return unsub
    }, [])
    return current
  }
}
