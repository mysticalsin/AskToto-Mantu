import { useEffect, useState } from 'react'
import { carefulPassNote, type MeetingAudioStatus } from '@shared/meeting-audio'
import type { TranscriptLine } from '@shared/ipc'

/** How often Review asks while a pass is queued, waiting or running, and how long it keeps asking after "none". */
const POLL_MS = 3_000

interface MeetingAudioApi {
  status(file: string): Promise<MeetingAudioStatus>
}
interface ReadApi {
  recallRead(file: string): Promise<{ ok: boolean; lines?: TranscriptLine[] }>
}

/**
 * The careful pass as Review sees it: a quiet one-line note while it runs ("Improving transcript... 40%"), and the
 * improved lines once it has rewritten the saved meeting. Polls only while a pass is active for this saved meeting;
 * a meeting with none (the setting is off, an older meeting, a cloud-speech meeting) costs one reply. The improved
 * lines come from the saved file, so what Review shows is what Recall shows.
 */
export function useCarefulPass(
  savedPath: string | null | undefined,
  liveLines: TranscriptLine[],
  api: () => { audio?: MeetingAudioApi; read?: ReadApi } = () => ({
    audio: window.toto?.meetingAudio,
    read: window.toto
  })
): { note: string | null; lines: TranscriptLine[]; better: TranscriptLine[] | undefined } {
  const [status, setStatus] = useState<MeetingAudioStatus>({ state: 'none' })
  const [improved, setImproved] = useState<{ file: string; lines: TranscriptLine[] } | null>(null)
  const file = savedPath ? (savedPath.split(/[\\/]/).pop() ?? null) : null

  useEffect(() => {
    setStatus({ state: 'none' })
    if (!file) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let lastRevision = 0
    const tick = async (): Promise<void> => {
      let next: MeetingAudioStatus = { state: 'none' }
      try {
        next = (await api().audio?.status(file)) ?? next
      } catch {
        /* quiet: the pass is an improvement, never an error */
      }
      if (cancelled) return
      setStatus(next)
      if (next.state === 'done' && (next.revision ?? 0) > lastRevision) {
        lastRevision = next.revision ?? 0
        try {
          const read = await api().read?.recallRead(file)
          if (!cancelled && read?.ok && read.lines) setImproved({ file, lines: read.lines })
        } catch {
          /* keep the live lines */
        }
      }
      if (next.state === 'queued' || next.state === 'waiting' || next.state === 'running')
        timer = setTimeout(() => void tick(), POLL_MS)
    }
    void tick()
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [file]) // eslint-disable-line react-hooks/exhaustive-deps

  // `better` is set only once the saved file was improved, so a new summary can be written from it.
  const better = improved && improved.file === file ? improved.lines : undefined
  return { note: carefulPassNote(status), lines: better ?? liveLines, better }
}
