import type { MeetingAudioSpeaker } from '@shared/meeting-audio'

/**
 * The renderer's side of the temporary meeting-audio spool: asks main whether this meeting is spooled, then hands over
 * each two-second chunk the worklet produced. It never waits on the spool for capture (every call is fire-and-forget
 * from the audio path) and stops sending for a channel the moment main says to (setting turned off, storage limit,
 * owner change). The audio goes to main over IPC only; it is not stored, logged or sent anywhere else from here.
 */
export interface MeetingAudioBridge {
  begin(startedAt: number): Promise<boolean>
  chunk(chunk: { startedAt: number; speaker: MeetingAudioSpeaker; startMs: number; pcm: Int16Array }): Promise<boolean>
}

const SAMPLE_RATE = 16_000

export interface MeetingAudioClient {
  /** True when main will spool this meeting. Never rejects. */
  begin(startedAt: number): Promise<boolean>
  /** Hands one worklet chunk to main; a no-op once main said stop for this meeting. */
  push(startedAt: number, speaker: MeetingAudioSpeaker, pcm: Int16Array): void
}

export function createMeetingAudioClient(
  bridge: () => MeetingAudioBridge | undefined,
  now: () => number = Date.now
): MeetingAudioClient {
  const stopped = new Set<number>()
  return {
    async begin(startedAt) {
      try {
        const api = bridge()
        if (!api || stopped.has(startedAt)) return false
        const enabled = await api.begin(startedAt)
        if (!enabled) stopped.add(startedAt)
        return enabled
      } catch {
        return false
      }
    },
    push(startedAt, speaker, pcm) {
      if (stopped.has(startedAt)) return
      try {
        const api = bridge()
        if (!api) return
        const startMs = Math.round(now() - (pcm.length / SAMPLE_RATE) * 1000)
        void api
          .chunk({ startedAt, speaker, startMs, pcm })
          .then((keep) => {
            if (!keep) stopped.add(startedAt)
          })
          .catch(() => stopped.add(startedAt))
      } catch {
        /* capture never depends on the spool */
      }
    }
  }
}

/** The one client the capture path uses; the bridge is resolved on every call so a missing preload is a quiet no-op. */
export const meetingAudioClient = createMeetingAudioClient(
  () => (globalThis as { window?: { toto?: { meetingAudio?: MeetingAudioBridge } } }).window?.toto?.meetingAudio
)
