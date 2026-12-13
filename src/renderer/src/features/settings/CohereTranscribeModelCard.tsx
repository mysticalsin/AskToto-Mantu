import { useCallback, useEffect, useRef, useState } from 'react'
import { COHERE_TRANSCRIBE_2_NANO_SPEC, type CohereTranscribeDeviceState } from '@shared/cohere-transcribe'
import { formatWhisperTierSize } from '@shared/whisper-device-tier'
import { TextButton } from '../../components/ui'

const POLL_INTERVAL_MS = 600

export function cohereSpecsLine(state: CohereTranscribeDeviceState): string {
  const size = formatWhisperTierSize(state.bytesTotal)
  const coreLabel = state.cpuCores === 1 ? '1 core' : `${state.cpuCores} cores`
  return `${state.ramGB} GB RAM · ${coreLabel} -> ${state.label} (${size} · ${COHERE_TRANSCRIBE_2_NANO_SPEC.supportedLanguages.length} languages)`
}

export function cohereProgressLine(state: CohereTranscribeDeviceState): string {
  const pct = Math.max(0, Math.min(100, Math.round(state.progress * 100)))
  const doneMb = Math.round(state.bytesDone / 1_000_000)
  const totalMb = Math.max(1, Math.round(state.bytesTotal / 1_000_000))
  return `Downloading ${state.label}: ${pct}% (${doneMb} / ${totalMb} MB)`
}

/**
 * Compact on-device Cohere Transcribe 2 Nano (518 MB, 14 languages, Apache-2.0) card
 * for Settings -> Speech & Audio. Auto-downloads when selected as the main transcription engine
 * (unless the user explicitly removed it), and can also be installed or removed manually.
 */
export function CohereTranscribeModelCard({ selected = false }: { selected?: boolean }): JSX.Element | null {
  const hasBridge = typeof window !== 'undefined' && typeof window.toto?.whisperTierState === 'function'
  const [state, setState] = useState<CohereTranscribeDeviceState | null>(null)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const mountedRef = useRef(true)
  const autoTriggeredRef = useRef(false)
  const busyRef = useRef(false)

  const refresh = useCallback(async (): Promise<CohereTranscribeDeviceState | null> => {
    if (!hasBridge) return null
    try {
      const next = await window.toto.whisperTierState()
      const cohere = next?.cohere ?? null
      if (mountedRef.current) setState(cohere)
      return cohere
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
      const res = await window.toto.whisperTierInstall({ target: 'cohere' })
      if (!mountedRef.current) return
      if (res.state?.cohere) setState(res.state.cohere)
      if (!res.ok && !res.state?.cohere?.ready) {
        setActionError(res.error ?? 'Could not download Cohere Transcribe 2 Nano.')
      }
    } catch (error) {
      if (mountedRef.current) {
        const msg = error instanceof Error && error.message.trim() ? error.message.trim() : ''
        setActionError(msg || 'Could not download Cohere Transcribe 2 Nano.')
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
      const res = await window.toto.whisperTierRemove({ target: 'cohere' })
      if (!mountedRef.current) return
      if (res.state?.cohere) setState(res.state.cohere)
      if (!res.ok) setActionError(res.error ?? 'Could not remove Cohere Transcribe 2 Nano.')
    } catch (error) {
      if (mountedRef.current) {
        const msg = error instanceof Error && error.message.trim() ? error.message.trim() : ''
        setActionError(msg || 'Could not remove Cohere Transcribe 2 Nano.')
      }
    } finally {
      busyRef.current = false
      if (mountedRef.current) setBusy(false)
      void refresh()
    }
  }, [hasBridge, refresh])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (!hasBridge) return
    void refresh().then((next) => {
      if (!mountedRef.current || !next) return
      if (
        selected &&
        !autoTriggeredRef.current &&
        next.available &&
        next.status === 'idle' &&
        !next.ready &&
        !next.userRemoved
      ) {
        autoTriggeredRef.current = true
        void startInstall()
      }
    })
  }, [selected, hasBridge, refresh, startInstall])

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
      data-testid="cohere-transcribe-model-card"
      className="flex flex-col gap-2 rounded-xl border border-[var(--cl-border)] bg-[color:var(--color-chip-wash)] p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="m-0 text-[13px] font-medium text-[color:var(--cl-foreground)]">{state.label}</h3>
          <span className={badgeCls}>{selected ? 'Active main model' : 'Fast · Compact'}</span>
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

      <p className="m-0 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">{cohereSpecsLine(state)}</p>

      {state.status === 'downloading' ? (
        <div className="flex flex-col gap-1">
          <p role="status" aria-live="polite" className="m-0 text-[12px] text-[color:var(--cl-foreground)]">
            {cohereProgressLine(state)}
          </p>
          <div
            role="progressbar"
            aria-label="Cohere Transcribe 2 Nano download progress"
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
          Ready offline (14 languages · live meetings, Speak to Text, and imports · Apache-2.0)
        </p>
      ) : (
        <p role="status" className="m-0 text-[12px] text-[color:var(--cl-muted-foreground)]">
          {state.status === 'error' && state.error
            ? state.error
            : `Compact high-accuracy speech model (${sizeLabel}, 14 languages, Apache-2.0). Installs offline for live transcription and Speak to Text.`}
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
