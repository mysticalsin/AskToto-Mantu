import { useCallback, useEffect, useRef, useState } from 'react'
import type { PublicSettings } from '@shared/ipc'
import { shouldUseBundledAsr } from '../../lib/asr-offline'
import { TextButton } from '../../components/ui'
import { ToggleRow } from '../../ui/Toggle'

type AsrImportModelState = { status: string; progress: number; ready: boolean; bytes: number }
type ModelActionResult = { ok: boolean; error?: string }

function modelFailure(ready: boolean, detail: string | undefined): string {
  const fallback = ready ? 'Could not remove Whisper model.' : 'Could not start Whisper download.'
  const text = detail?.trim()
  return text ? text : fallback
}

/** The packaged live worker cannot select the larger import model (MQA-311). */
export function WhisperQualityRow({
  bundled,
  settings,
  patch
}: {
  bundled: boolean | null | undefined
  settings: Pick<PublicSettings, 'asrEngine' | 'asrQuality' | 'managedKeys'>
  patch: (p: Partial<PublicSettings>) => void
}): JSX.Element | null {
  if (settings.asrEngine !== 'whisper') return null
  if (!shouldUseBundledAsr(import.meta.env.PROD, bundled)) {
    return (
      <ToggleRow
        label="Prefer large live Whisper (development)"
        on={settings.asrQuality === 'best'}
        onChange={(v) => patch({ asrQuality: v ? 'best' : 'fast' })}
        disabled={settings.managedKeys.includes('asrQuality')}
      />
    )
  }
  return (
    <p className="m-0 px-1 py-2 text-[12px] leading-snug text-[color:var(--cl-muted-foreground)]">
      Live Whisper uses the compact Whisper base model in this build. The optional larger model applies to imported
      recordings, not live transcription.
    </p>
  )
}

/** Availability and the selected import engine are separate, so an installed model is not called active. */
export function asrImportModelDescription(state: AsrImportModelState, engine: PublicSettings['asrEngine']): string {
  const gb = (state.bytes / 1e9).toFixed(2)
  if (state.status === 'downloading') {
    return (
      `Downloading Whisper large-v3-turbo for imported recordings: ` +
      `${Math.round(state.progress * 100)}% of ${gb} GB.`
    )
  }
  const availability = state.ready
    ? `Whisper large-v3-turbo import model installed (${gb} GB).`
    : engine === 'parakeet'
      ? `The optional Whisper import model is ${gb} GB.`
      : `Optional Whisper large-v3-turbo import model: ${gb} GB download. ` +
        'Whisper imports use the compact base model until it is available.'
  const selection =
    engine === 'parakeet'
      ? ' Parakeet is selected, so imports still use Parakeet. Select Whisper to use this model for imports.'
      : ' Available larger models are used for Whisper imports.'
  return `${availability}${selection} The larger model does not upgrade live transcription.`
}

/** Optional import-only model; state its download size before the user starts the transfer. */
export function AsrModelRow({ engine }: { engine: PublicSettings['asrEngine'] }): JSX.Element | null {
  const [state, setState] = useState<{
    status: string
    progress: number
    error?: string
    ready: boolean
    bytes: number
    available?: boolean
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const busyRef = useRef(false)
  const mountedRef = useRef(true)
  const seenStatus = useRef<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const next = await window.toto.asrModelState()
      if (mountedRef.current) setState(next)
    } catch {
      if (mountedRef.current) setState(null)
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // Poll only while a transfer is actually running — 1.61 GB takes minutes, and a progress bar that does
  // not move is worse than no progress bar.
  useEffect(() => {
    if (state?.status !== 'downloading') return
    const t = setInterval(() => void refresh(), 700)
    return () => clearInterval(t)
  }, [state?.status, refresh])

  useEffect(() => {
    const status = state?.status ?? null
    const previous = seenStatus.current
    seenStatus.current = status
    if (previous !== null && previous !== status && (status === 'downloading' || status === 'ready')) {
      setActionError(null)
    }
  }, [state?.status])

  if (!state || state.available === false) return null // a lean install cannot run this import-only model
  const gb = (state.bytes / 1e9).toFixed(2)
  // Parakeet imports do not use this file. Do not start a large download until Whisper is selected.
  const offerTransfer = engine !== 'parakeet' || state.ready || state.status === 'downloading'

  return (
    <div className="-mt-1 flex flex-col gap-1 pl-1 text-[12px] text-[color:var(--color-ink-3)]">
      <div className="flex items-start justify-between gap-3">
        <span>
          {asrImportModelDescription(state, engine)}
          {state.status === 'error' && state.error ? ` ${state.error}` : ''}
        </span>
        {offerTransfer && state.status !== 'downloading' && (
          <TextButton
            disabled={busy}
            onClick={async () => {
              if (busyRef.current) return
              busyRef.current = true
              setBusy(true)
              setActionError(null)
              const ready = state.ready
              let res: ModelActionResult | undefined
              try {
                if (state.ready) res = await window.toto.asrModelRemove()
                else res = await window.toto.asrModelFetch()
                if (mountedRef.current && !res?.ok) setActionError(modelFailure(ready, res?.error))
              } catch (error) {
                const message = error instanceof Error ? error.message.trim() : ''
                if (mountedRef.current) setActionError(modelFailure(ready, message))
              } finally {
                busyRef.current = false
                if (mountedRef.current) setBusy(false)
                void refresh()
              }
            }}
          >
            {busy ? 'Working…' : state.ready ? 'Remove' : `Download ${gb} GB`}
          </TextButton>
        )}
      </div>
      {actionError ? (
        <p role="status" aria-live="polite" className="m-0 text-[12px] text-[color:var(--cl-destructive)]">
          {actionError}
        </p>
      ) : null}
    </div>
  )
}
