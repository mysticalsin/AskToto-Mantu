import { useCallback, useEffect, useRef, useState } from 'react'
import type { PublicSettings } from '@shared/ipc'
import {
  createBarSpeakToWriteController,
  type BarSpeakToWriteController,
  type BarSpeakToWriteState
} from '../lib/bar-speak-to-write'
import { VOICE_MEMO_MAX_MS, VOICE_MEMO_SEGMENT_MS } from '../lib/bar-speak-audio'
import { QuickVoiceMemoButton } from './QuickVoiceMemoButton'
import { isWindows } from '../lib/keys'

export interface ConnectedQuickVoiceMemoProps {
  disabled?: boolean
  onSaved?: () => void
}

export function ConnectedQuickVoiceMemo({ disabled = false, onSaved }: ConnectedQuickVoiceMemoProps): JSX.Element {
  const [status, setStatus] = useState<BarSpeakToWriteState>('idle')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const incompleteRef = useRef(false)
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
    // The recorder is idle by now, so the write needs its own flag for the button to stay busy.
    setSaving(true)
    try {
      const created = await createMemo({
        title,
        transcript: clean,
        durationSec,
        source: 'desktop',
        tags: ['memo']
      })
      if (!created) {
        setNotice(null)
        setErrorMessage('Could not save voice memo.')
        return false
      }
      setErrorMessage(null)
      if (incompleteRef.current) setNotice('Saved, but part could not be transcribed')
      else if (durationSec * 1000 >= VOICE_MEMO_MAX_MS - 1000) setNotice('10 minute limit reached, memo saved')
      onSavedRef.current?.()
      return true
    } catch {
      setNotice(null)
      setErrorMessage('Could not save voice memo.')
      return false
    } finally {
      setSaving(false)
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
      maxDurationMs: VOICE_MEMO_MAX_MS,
      segmentMs: VOICE_MEMO_SEGMENT_MS,
      onMicNotice: setNotice,
      onIncomplete: () => {
        incompleteRef.current = true
      },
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
      // Closing the panel must not throw away what was said: stop, which saves, then release. A memo already being
      // transcribed has released the microphone and is left to finish.
      const state = controller.getState()
      if (state === 'listening') void controller.stop().finally(() => controller.dispose())
      else if (state !== 'transcribing') controller.dispose()
      controllerRef.current = null
    }
  }, [persistTranscript])

  const busy = status === 'transcribing' || saving
  return (
    <QuickVoiceMemoButton
      recording={status === 'listening'}
      disabled={disabled || busy}
      transcribing={busy}
      errorMessage={errorMessage}
      notice={notice}
      onStartRecording={async () => {
        setNotice(null)
        incompleteRef.current = false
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
