import { useCallback, useEffect, useRef, useState } from 'react'
import type { PublicSettings } from '@shared/ipc'
import { formatWhisperTierSize, WHISPER_DEVICE_TIERS, type WhisperDeviceTierState } from '@shared/whisper-device-tier'
import { selectHardwareSpeechProfile } from '@shared/speech-hardware-tier'
import { TextButton } from '../../components/ui'

const POLL_INTERVAL_MS = 600
const INITIAL_POLL_DELAY_MS = 150

function notifySpeechTierChanged(): void {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    window.dispatchEvent(new CustomEvent('metis:speech-tier-changed'))
  }
}

export function whisperDeviceSpecsLine(state: WhisperDeviceTierState): string {
  const rec = WHISPER_DEVICE_TIERS[state.recommendedTierId]
  const size = formatWhisperTierSize(rec.totalBytes)
  const coreLabel = state.cpuCores === 1 ? '1 core' : `${state.cpuCores} cores`
  return `${state.ramGB} GB RAM · ${coreLabel} -> ${rec.label} (${size})`
}

export function whisperDeviceProgressLine(state: WhisperDeviceTierState): string {
  const pct = Math.max(0, Math.min(100, Math.round(state.progress * 100)))
  const doneMb = Math.round(state.bytesDone / 1_000_000)
  const totalMb = Math.max(1, Math.round(state.bytesTotal / 1_000_000))
  return `Downloading ${state.label}: ${pct}% (${doneMb} / ${totalMb} MB)`
}

/**
 * Hardware-aware offline Whisper tier card (live meetings + imported recordings).
 * Renders only when Whisper is selected and the whisper-tier preload bridge is present.
 */
export function WhisperDeviceModelCard({ engine }: { engine: PublicSettings['asrEngine'] }): JSX.Element | null {
  const hasBridge = typeof window !== 'undefined' && typeof window.toto?.whisperTierState === 'function'
  const [state, setState] = useState<WhisperDeviceTierState | null>(null)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const mountedRef = useRef(true)
  const autoTriggeredRef = useRef(false)
  const busyRef = useRef(false)

  const refresh = useCallback(async (): Promise<WhisperDeviceTierState | null> => {
    if (!hasBridge) return null
    try {
      const next = await window.toto.whisperTierState()
      if (mountedRef.current) setState(next)
      return next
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
      const res = await window.toto.whisperTierInstall()
      if (!mountedRef.current) return
      if (res.state) setState(res.state)
      if (!res.ok && !res.state?.ready) {
        setActionError(res.error ?? 'Could not download the Whisper model.')
      }
    } catch (error) {
      if (mountedRef.current) {
        const msg = error instanceof Error && error.message.trim() ? error.message.trim() : ''
        setActionError(msg || 'Could not download the Whisper model.')
      }
    } finally {
      busyRef.current = false
      if (mountedRef.current) setBusy(false)
      void refresh()
      notifySpeechTierChanged()
    }
  }, [hasBridge, refresh])

  const removeModels = useCallback(async (): Promise<void> => {
    if (!hasBridge || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setActionError(null)
    try {
      const res = await window.toto.whisperTierRemove()
      if (!mountedRef.current) return
      if (res.state) setState(res.state)
      if (!res.ok) setActionError(res.error ?? 'Could not remove the Whisper model.')
    } catch (error) {
      if (mountedRef.current) {
        const msg = error instanceof Error && error.message.trim() ? error.message.trim() : ''
        setActionError(msg || 'Could not remove the Whisper model.')
      }
    } finally {
      busyRef.current = false
      if (mountedRef.current) setBusy(false)
      void refresh()
      notifySpeechTierChanged()
    }
  }, [hasBridge, refresh])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (engine !== 'whisper' || !hasBridge) return
    void refresh().then((next) => {
      if (!mountedRef.current || !next) return
      if (!autoTriggeredRef.current && next.available && next.status === 'idle' && !next.ready && !next.userRemoved) {
        autoTriggeredRef.current = true
        void startInstall()
      }
    })
  }, [engine, hasBridge, refresh, startInstall])

  const polling = busy || state?.status === 'downloading'
  useEffect(() => {
    if (engine !== 'whisper' || !hasBridge || !polling) return
    const kick = setTimeout(() => {
      void refresh()
      notifySpeechTierChanged()
    }, INITIAL_POLL_DELAY_MS)
    const timer = setInterval(() => void refresh(), POLL_INTERVAL_MS)
    return () => {
      clearTimeout(kick)
      clearInterval(timer)
    }
  }, [engine, hasBridge, polling, refresh])

  if (engine !== 'whisper' || !hasBridge || !state || !state.available) return null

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
      data-testid="whisper-device-model-card"
      className="flex flex-col gap-2 rounded-xl border border-[var(--cl-border)] bg-[color:var(--color-chip-wash)] p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="m-0 text-[13px] font-medium text-[color:var(--cl-foreground)]">{state.label}</h3>
          <span className={badgeCls}>Recommended for this device</span>
        </div>
        {state.status !== 'downloading' && (
          <TextButton
            disabled={busy}
            onClick={() => {
              if (state.ready) void removeModels()
              else void startInstall()
            }}
          >
            {actionLabel}
          </TextButton>
        )}
      </div>

      <p className="m-0 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
        {whisperDeviceSpecsLine(state)}
      </p>
      {(() => {
        const gib = 1024 ** 3
        const profile = selectHardwareSpeechProfile({
          totalMemoryBytes: state.ramGB * gib,
          availableMemoryBytes: Math.max(1, state.ramGB * 0.4) * gib,
          cpuCores: state.cpuCores,
          arch: 'x64',
          platform: typeof navigator !== 'undefined' && /mac/i.test(navigator.platform) ? 'darwin' : 'win32'
        })
        if (!profile.s1MiniDefaultActive) return null
        return (
          <p className="m-0 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
            Low-end decode budget active: max {profile.asrThreads} threads · {profile.whisperTier.spec.label}
          </p>
        )
      })()}

      {state.status === 'downloading' ? (
        <div className="flex flex-col gap-1">
          <p role="status" aria-live="polite" className="m-0 text-[12px] text-[color:var(--cl-foreground)]">
            {whisperDeviceProgressLine(state)}
          </p>
          <div
            role="progressbar"
            aria-label="Whisper model download progress"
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
          Ready offline (99 languages · live &amp; imports)
        </p>
      ) : (
        <p role="status" className="m-0 text-[12px] text-[color:var(--cl-muted-foreground)]">
          {state.status === 'error' && state.error
            ? state.error
            : `Not installed (${sizeLabel}). Installs automatically when Whisper is active.`}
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
