import { useCallback, useEffect, useRef, useState } from 'react'
import type { PublicSettings } from '@shared/ipc'
import { COHERE_DEVICE_TIERS, type CohereDeviceState } from '@shared/cohere-device-tier'
import { formatWhisperTierSize } from '@shared/whisper-device-tier'
import { TextButton } from '../../components/ui'
import {
  dispatchSpeechTierChanged,
  publishSpeechTierState,
  refreshSpeechTierState,
  setSpeechTierBusy,
  useSpeechTierState
} from './speech-tier-store'

export function cohereDeviceSpecsLine(state: CohereDeviceState): string {
  const rec = COHERE_DEVICE_TIERS[state.recommendedTierId]
  const size = formatWhisperTierSize(rec.totalBytes)
  const coreLabel = state.cpuCores === 1 ? '1 core' : `${state.cpuCores} cores`
  const threadLabel = state.threads === 1 ? '1 thread' : `${state.threads} threads`
  return `${state.ramGB} GB RAM · ${coreLabel} -> ${rec.label} (${size}, ${threadLabel})`
}

export function cohereDeviceProgressLine(state: CohereDeviceState): string {
  const pct = Math.max(0, Math.min(100, Math.round(state.progress * 100)))
  const doneMb = Math.round(state.bytesDone / 1_000_000)
  const totalMb = Math.max(1, Math.round(state.bytesTotal / 1_000_000))
  return `Downloading ${state.label}: ${pct}% (${doneMb} / ${totalMb} MB)`
}

/**
 * Hardware-aware offline Cohere Transcribe 2 card (live meetings, Speak to Text, and imports).
 * Renders when Cohere is selected and the whisper-tier preload bridge is present.
 */
export function CohereDeviceModelCard({ engine }: { engine: PublicSettings['asrEngine'] }): JSX.Element | null {
  const hasBridge = typeof window !== 'undefined' && typeof window.toto?.whisperTierState === 'function'
  const tierState = useSpeechTierState()
  const state = tierState?.cohere ?? null
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const mountedRef = useRef(true)
  const autoTriggeredRef = useRef(false)
  const busyRef = useRef(false)

  const startInstall = useCallback(async (): Promise<void> => {
    if (!hasBridge || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setSpeechTierBusy('cohere', true)
    setActionError(null)
    try {
      const res = await window.toto.whisperTierInstall({ target: 'cohere' })
      if (res.state) publishSpeechTierState(res.state)
      if (!mountedRef.current) return
      if (!res.ok && !res.state?.cohere?.ready) {
        setActionError(res.error ?? 'Could not download Cohere Transcribe 2.')
      }
    } catch (error) {
      if (mountedRef.current) {
        const msg = error instanceof Error && error.message.trim() ? error.message.trim() : ''
        setActionError(msg || 'Could not download Cohere Transcribe 2.')
      }
    } finally {
      busyRef.current = false
      setSpeechTierBusy('cohere', false)
      if (mountedRef.current) setBusy(false)
      void refreshSpeechTierState()
      dispatchSpeechTierChanged()
    }
  }, [hasBridge])

  const removeModel = useCallback(async (): Promise<void> => {
    if (!hasBridge || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setSpeechTierBusy('cohere', true)
    setActionError(null)
    try {
      const res = await window.toto.whisperTierRemove({ target: 'cohere' })
      if (res.state) publishSpeechTierState(res.state)
      if (!mountedRef.current) return
      if (!res.ok) setActionError(res.error ?? 'Could not remove Cohere Transcribe 2.')
    } catch (error) {
      if (mountedRef.current) {
        const msg = error instanceof Error && error.message.trim() ? error.message.trim() : ''
        setActionError(msg || 'Could not remove Cohere Transcribe 2.')
      }
    } finally {
      busyRef.current = false
      setSpeechTierBusy('cohere', false)
      if (mountedRef.current) setBusy(false)
      void refreshSpeechTierState()
      dispatchSpeechTierChanged()
    }
  }, [hasBridge])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      setSpeechTierBusy('cohere', false)
    }
  }, [])

  useEffect(() => {
    if (engine !== 'cohere' || !hasBridge || !state) return
    if (!autoTriggeredRef.current && state.available && state.status === 'idle' && !state.ready && !state.userRemoved) {
      autoTriggeredRef.current = true
      void startInstall()
    }
  }, [engine, hasBridge, state, startInstall])

  if (engine !== 'cohere' || !hasBridge || !state) return null

  const pct = Math.max(0, Math.min(100, Math.round(state.progress * 100)))
  const sizeLabel = formatWhisperTierSize(state.bytesTotal)
  const badgeCls =
    'rounded-md bg-[color:var(--color-chip-wash)] px-2 py-0.5 ' +
    'text-[11px] font-medium text-[color:var(--cl-foreground)]'
  const actionLabel = busy
    ? 'Working...'
    : state.ready
      ? 'Remove'
      : state.status === 'error'
        ? 'Retry'
        : `Install ${sizeLabel}`

  return (
    <section
      data-testid="cohere-device-model-card"
      className="flex flex-col gap-2 rounded-xl border border-[var(--cl-border)] bg-[color:var(--color-chip-wash)] p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="m-0 text-[13px] font-medium text-[color:var(--cl-foreground)]">{state.label}</h3>
          {state.recommended && <span className={badgeCls}>Matched to this device</span>}
        </div>
        {state.available && state.status !== 'downloading' && (
          <TextButton
            disabled={busy}
            onClick={() => {
              if (state.ready) void removeModel()
              else void startInstall()
            }}
          >
            {actionLabel}
          </TextButton>
        )}
      </div>

      <p className="m-0 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
        {cohereDeviceSpecsLine(state)}
      </p>

      {!state.available ? (
        <p role="status" className="m-0 text-[12px] text-[color:var(--cl-muted-foreground)]">
          {state.reason}
        </p>
      ) : state.status === 'downloading' ? (
        <div className="flex flex-col gap-1">
          <p role="status" aria-live="polite" className="m-0 text-[12px] text-[color:var(--cl-foreground)]">
            {cohereDeviceProgressLine(state)}
          </p>
          <div
            role="progressbar"
            aria-label="Cohere Transcribe 2 model download progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
            className="h-1.5 w-full overflow-hidden rounded-full bg-[color:var(--cl-border)]"
          >
            <div
              className="h-full rounded-full bg-[color:var(--cl-primary)] transition-all"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      ) : state.ready ? (
        <p role="status" className="m-0 text-[12px] text-[color:var(--cl-muted-foreground)]">
          Ready offline (14 languages · live meetings, Speak to Text &amp; imports)
        </p>
      ) : (
        <p role="status" className="m-0 text-[12px] text-[color:var(--cl-muted-foreground)]">
          {state.status === 'error' && state.error
            ? state.error
            : `Not installed (${sizeLabel}). Downloads automatically for your device when Cohere Transcribe 2 is active.`}
        </p>
      )}

      {actionError ? (
        <p role="status" aria-live="polite" className="m-0 text-[12px] text-[color:var(--cl-destructive)]">
          {actionError}
        </p>
      ) : null}
    </section>
  )
}
