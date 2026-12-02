import { useCallback, useEffect, useRef, useState } from 'react'
import type { VoxtralDeviceState } from '@shared/speech-hardware-tier'
import { formatWhisperTierSize } from '@shared/whisper-device-tier'
import { TextButton } from '../../components/ui'

const POLL_INTERVAL_MS = 600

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
 * Hardware-gated Mistral Voxtral Mini 3B (Audio AI) card for Settings -> On-Device Speech.
 * Appears ONLY on high-spec devices (>= 16 GB RAM, >= 6 cores, >= 5 GB available RAM) so low-end
 * laptops stay completely uncluttered and zero-stutter on Parakeet / Whisper Base + s1-mini.
 */
export function VoxtralAudioModelCard(): JSX.Element | null {
  const hasBridge = typeof window !== 'undefined' && typeof window.toto?.whisperTierState === 'function'
  const [state, setState] = useState<VoxtralDeviceState | null>(null)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const mountedRef = useRef(true)
  const busyRef = useRef(false)

  const refresh = useCallback(async (): Promise<VoxtralDeviceState | null> => {
    if (!hasBridge) return null
    try {
      const next = await window.toto.whisperTierState()
      const vox = next?.voxtral ?? null
      if (mountedRef.current) setState(vox)
      return vox
    } catch {
      if (mountedRef.current) setState(null)
      return null
    }
  }, [hasBridge])

  const startInstall = useCallback(async (): Promise<void> => {
    if (!hasBridge || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setActionError(null)
    try {
      const res = await window.toto.whisperTierInstall({ target: 'voxtral' })
      if (!mountedRef.current) return
      if (res.state?.voxtral) setState(res.state.voxtral)
      if (!res.ok && !res.state?.voxtral?.ready) {
        setActionError(res.error ?? 'Could not download Mistral Voxtral Realtime 4B.')
      }
    } catch (error) {
      if (mountedRef.current) {
        const msg = error instanceof Error && error.message.trim() ? error.message.trim() : ''
        setActionError(msg || 'Could not download Mistral Voxtral Realtime 4B.')
      }
    } finally {
      busyRef.current = false
      if (mountedRef.current) setBusy(false)
      void refresh()
    }
  }, [hasBridge, refresh])

  const removeModel = useCallback(async (): Promise<void> => {
    if (!hasBridge || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setActionError(null)
    try {
      const res = await window.toto.whisperTierRemove({ target: 'voxtral' })
      if (!mountedRef.current) return
      if (res.state?.voxtral) setState(res.state.voxtral)
      if (!res.ok) setActionError(res.error ?? 'Could not remove Mistral Voxtral Realtime 4B.')
    } catch (error) {
      if (mountedRef.current) {
        const msg = error instanceof Error && error.message.trim() ? error.message.trim() : ''
        setActionError(msg || 'Could not remove Mistral Voxtral Realtime 4B.')
      }
    } finally {
      busyRef.current = false
      if (mountedRef.current) setBusy(false)
      void refresh()
    }
  }, [hasBridge, refresh])

  useEffect(() => {
    mountedRef.current = true
    if (hasBridge) void refresh()
    return () => {
      mountedRef.current = false
    }
  }, [hasBridge, refresh])

  useEffect(() => {
    if (!hasBridge || state?.status !== 'downloading') return
    const timer = setInterval(() => void refresh(), POLL_INTERVAL_MS)
    return () => clearInterval(timer)
  }, [hasBridge, state?.status, refresh])

  if (!hasBridge || !state || !state.available) return null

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
      data-testid="voxtral-audio-model-card"
      className="flex flex-col gap-2 rounded-xl border border-[var(--cl-border)] bg-[color:var(--color-chip-wash)] p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="m-0 text-[13px] font-medium text-[color:var(--cl-foreground)]">{state.label}</h3>
          {state.recommended && <span className={badgeCls}>Recommended for this device</span>}
        </div>
        {state.status !== 'downloading' && (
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
        {voxtralSpecsLine(state)}
      </p>

      {state.status === 'downloading' ? (
        <div className="flex flex-col gap-1">
          <p role="status" aria-live="polite" className="m-0 text-[12px] text-[color:var(--cl-foreground)]">
            {voxtralProgressLine(state)}
          </p>
          <div
            role="progressbar"
            aria-label="Voxtral model download progress"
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
          Ready offline (13 languages · sub-500ms voice-to-text · zero-stutter GPU/CPU budget)
        </p>
      ) : (
        <p role="status" className="m-0 text-[12px] text-[color:var(--cl-muted-foreground)]">
          {state.status === 'error' && state.error
            ? state.error
            : `Latest Mistral real-time voice-to-text (${sizeLabel}, 13 languages, Apache-2.0). Live captions stay instant with zero stutter.`}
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
