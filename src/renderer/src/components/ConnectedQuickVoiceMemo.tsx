import { useCallback, useEffect, useRef, useState } from 'react'
import type { PublicSettings } from '@shared/ipc'
import {
  createBarSpeakToWriteController,
  type BarSpeakToWriteController,
  type BarSpeakToWriteState
} from '../lib/bar-speak-to-write'
import { QuickVoiceMemoButton } from './QuickVoiceMemoButton'
import { isWindows } from '../lib/keys'

export interface ConnectedQuickVoiceMemoProps {
  disabled?: boolean
  onSaved?: () => void
}

export function ConnectedQuickVoiceMemo({ disabled = false, onSaved }: ConnectedQuickVoiceMemoProps): JSX.Element {
  const [status, setStatus] = useState<BarSpeakToWriteState>('idle')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const durationRef = useRef(0)
  const startedAtRef = useRef<number | null>(null)
  const manualStopRef = useRef(false)
  const settingsRef = useRef<Pick<PublicSettings, 'asrEngine' | 'asrLanguage' | 'micDeviceId'> | null>(null)
  const onSavedRef = useRef(onSaved)
  onSavedRef.current = onSaved
  const controllerRef = useRef<BarSpeakToWriteController | null>(null)

  const persistTranscript = useCallback(async (text: string, durationSec: number): Promise<boolean> => {
    const clean = text.trim()
    if (!clean) return false
    const createMemo = window.toto?.meetingWorkflows?.createVoiceMemo
    if (typeof createMemo !== 'function') {
      setErrorMessage('Voice memos unavailable.')
      return false
    }
    const title =
      clean
        .split(/[.!?\n]/)[0]
        ?.trim()
        .slice(0, 60) || 'Voice memo'
    try {
      const created = await createMemo({
        title,
        transcript: clean,
        durationSec,
        source: 'desktop',
        tags: ['memo']
      })
      if (!created) {
        setErrorMessage('Could not save voice memo.')
        return false
      }
      setErrorMessage(null)
      onSavedRef.current?.()
      return true
    } catch {
      setErrorMessage('Could not save voice memo.')
      return false
    }
  }, [])

  useEffect(() => {
    let alive = true
    const loadSettings = (): void => {
      const getSettings = window.toto?.getSettings
      if (typeof getSettings !== 'function') return
      void getSettings()
        .then((next) => {
          if (alive && next) settingsRef.current = next
        })
        .catch(() => undefined)
    }
    loadSettings()
    const unsub =
      typeof window.toto?.onSettingsChanged === 'function' ? window.toto.onSettingsChanged(loadSettings) : undefined
    return () => {
      alive = false
      unsub?.()
    }
  }, [])

  useEffect(() => {
    const controller = createBarSpeakToWriteController({
      getAsrBackend: () => settingsRef.current?.asrEngine,
      getLanguage: () => settingsRef.current?.asrLanguage,
      getMicDeviceId: () => settingsRef.current?.micDeviceId,
      parakeetFeed: (samples, speaker, startedAt, partial, language) =>
        window.toto.parakeetFeed(samples, speaker, startedAt, partial, language),
      appleSpeechFeed: !isWindows
        ? (samples, speaker, startedAt, partial) => window.toto.appleSpeechFeed(samples, speaker, startedAt, partial)
        : undefined,
      whisperSherpaFeed: (samples, speaker, startedAt, partial, language) =>
        window.toto.whisperSherpaFeed(samples, speaker, startedAt, partial, language),
      cohereSherpaFeed: (samples, speaker, startedAt, partial, language) =>
        window.toto.cohereSherpaFeed(samples, speaker, startedAt, partial, language),
      onStateChange: (next, msg) => {
        setStatus(next)
        if (next === 'error') {
          startedAtRef.current = null
          setErrorMessage(msg ?? 'Could not capture voice memo.')
        } else if (next === 'listening') {
          startedAtRef.current = Date.now()
          durationRef.current = 0
          setErrorMessage(null)
        } else if (next === 'transcribing') {
          if (startedAtRef.current !== null && !manualStopRef.current) {
            durationRef.current = Math.max(1, Math.round((Date.now() - startedAtRef.current) / 1000))
            startedAtRef.current = null
          }
        } else if (next === 'idle') {
          startedAtRef.current = null
        }
      },
      onTranscript: (text) => {
        // When stopped via onStopAndSave, that caller awaits createVoiceMemo directly.
        if (manualStopRef.current) return
        const elapsedSec =
          durationRef.current > 0
            ? durationRef.current
            : startedAtRef.current !== null
              ? Math.max(1, Math.round((Date.now() - startedAtRef.current) / 1000))
              : 0
        startedAtRef.current = null
        durationRef.current = 0
        void persistTranscript(text, elapsedSec)
      }
    })
    controllerRef.current = controller
    return () => {
      controller.dispose()
      controllerRef.current = null
    }
  }, [persistTranscript])

  return (
    <QuickVoiceMemoButton
      recording={status === 'listening'}
      disabled={disabled || status === 'transcribing'}
      errorMessage={errorMessage}
      onStartRecording={async () => {
        durationRef.current = 0
        startedAtRef.current = Date.now()
        setErrorMessage(null)
        await controllerRef.current?.start()
      }}
      onStopAndSave={async (sec) => {
        const effectiveSec =
          sec > 0
            ? sec
            : startedAtRef.current !== null
              ? Math.max(1, Math.round((Date.now() - startedAtRef.current) / 1000))
              : 0
        durationRef.current = effectiveSec
        startedAtRef.current = null
        manualStopRef.current = true
        try {
          const transcript = (await controllerRef.current?.stop()) ?? ''
          return await persistTranscript(transcript, effectiveSec)
        } finally {
          manualStopRef.current = false
        }
      }}
    />
  )
}
