import { useEffect, useRef, useState } from 'react'
import {
  createBarSpeakToWriteController,
  type BarSpeakToWriteController,
  type BarSpeakToWriteState
} from '../lib/bar-speak-to-write'
import { QuickVoiceMemoButton } from './QuickVoiceMemoButton'

export function ConnectedQuickVoiceMemo({ disabled = false }: { disabled?: boolean }): JSX.Element {
  const [status, setStatus] = useState<BarSpeakToWriteState>('idle')
  const durationRef = useRef(0)
  const controllerRef = useRef<BarSpeakToWriteController | null>(null)

  useEffect(() => {
    const controller = createBarSpeakToWriteController({
      parakeetFeed: (samples, speaker, startedAt, partial, language) =>
        window.toto.parakeetFeed(samples, speaker, startedAt, partial, language),
      appleSpeechFeed: (samples, speaker, startedAt, partial) =>
        window.toto.appleSpeechFeed(samples, speaker, startedAt, partial),
      whisperSherpaFeed: (samples, speaker, startedAt, partial, language) =>
        window.toto.whisperSherpaFeed(samples, speaker, startedAt, partial, language),
      onStateChange: (next) => setStatus(next),
      onTranscript: (text) => {
        const clean = text.trim()
        if (!clean) return
        const title = clean.split(/[.!?\n]/)[0]?.trim().slice(0, 60) || 'Voice memo'
        void window.toto?.meetingWorkflows
          ?.createVoiceMemo({
            title,
            transcript: clean,
            durationSec: durationRef.current,
            source: 'desktop',
            tags: ['memo']
          })
          .catch(() => undefined)
      }
    })
    controllerRef.current = controller
    return () => {
      controller.dispose()
      controllerRef.current = null
    }
  }, [])

  return (
    <QuickVoiceMemoButton
      recording={status === 'listening'}
      disabled={disabled || status === 'transcribing'}
      onStartRecording={async () => {
        durationRef.current = 0
        await controllerRef.current?.start()
      }}
      onStopAndSave={async (sec) => {
        durationRef.current = sec
        await controllerRef.current?.stop()
      }}
    />
  )
}
