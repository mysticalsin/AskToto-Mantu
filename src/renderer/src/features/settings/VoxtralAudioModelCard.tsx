import { useCallback, useEffect, useRef, useState } from 'react'
import type { VoxtralDeviceState } from '@shared/speech-hardware-tier'
import { formatWhisperTierSize } from '@shared/whisper-device-tier'
import { TextButton } from '../../components/ui'
import {
  dispatchSpeechTierChanged,
  publishSpeechTierState,
  refreshSpeechTierState,
  setSpeechTierBusy,
  useSpeechTierState
} from './speech-tier-store'

export function voxtralSpecsLine(state: VoxtralDeviceState): string {
  const size = formatWhisperTierSize(state.bytesTotal)
  const coreLabel = state.cpuCores === 1 ? '1 core' : `${state.cpuCores} cores`
  return `${state.ramGB} GB RAM · ${coreLabel} -> ${state.label} (${size})`
}

export function voxtralProgressLine(state: VoxtralDeviceState): string {
  const pct = Math.max(0, Math.min(100, Math.round(state.progress * 100)))
  const doneMb = Math.round(state.bytesDone / 1_000_000)
  const totalMb = Math.max(1, Math.round(state.bytesTotal / 1_000_000))
  return `Downloading ${state.label}: ${pct}% (${doneMb} / ${totalMb} MB)`
}

/**
 * Voxtral card for Settings -> On-Device Speech: only for a model already on this computer, so it can be removed.
 */
export function VoxtralAudioModelCard(): JSX.Element | null {
  const hasBridge = typeof window !== 'undefined' && typeof window.toto?.whisperTierState === 'function'
  const tierState = useSpeechTierState()
  const state = tierState?.voxtral ?? null
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const mountedRef = useRef(true)
  const busyRef = useRef(false)

  const removeModel = useCallback(async (): Promise<void> => {
    if (!hasBridge || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setSpeechTierBusy('voxtral', true)
    setActionError(null)
    try {
      const res = await window.toto.whisperTierRemove({ target: 'voxtral' })
      if (res.state) publishSpeechTierState(res.state)
      if (!mountedRef.current) return
      if (!res.ok) setActionError(res.error ?? 'Could not remove Mistral Voxtral Realtime 4B.')
    } catch (error) {
      if (mountedRef.current) {
        const msg = error instanceof Error && error.message.trim() ? error.message.trim() : ''
        setActionError(msg || 'Could not remove Mistral Voxtral Realtime 4B.')
      }
    } finally {
      busyRef.current = false
      setSpeechTierBusy('voxtral', false)
      if (mountedRef.current) setBusy(false)
      void refreshSpeechTierState()
      dispatchSpeechTierChanged()
    }
  }, [hasBridge])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      setSpeechTierBusy('voxtral', false)
    }
  }, [])

  // Never offered for download; files already here can be removed.
  if (!hasBridge || !state?.ready) return null

  return (
    <section
      data-testid="voxtral-audio-model-card"
      className="flex flex-col gap-2 rounded-xl border border-[var(--cl-border)] bg-[color:var(--color-chip-wash)] p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="m-0 text-[13px] font-medium text-[color:var(--cl-foreground)]">{state.label}</h3>
        <TextButton disabled={busy} onClick={() => void removeModel()}>
          {busy ? 'Working...' : 'Remove'}
        </TextButton>
      </div>
      <p className="m-0 text-[12px] text-[color:var(--cl-muted-foreground)]">
        Downloaded earlier ({formatWhisperTierSize(state.bytesTotal)}). Métis does not transcribe with it yet.
      </p>
      {actionError ? (
        <p role="status" aria-live="polite" className="m-0 text-[12px] text-[color:var(--cl-destructive)]">
          {actionError}
        </p>
      ) : null}
    </section>
  )
}
