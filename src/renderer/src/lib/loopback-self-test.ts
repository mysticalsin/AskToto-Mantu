import { acquireLoopback } from './listen'

const AUDIO_TRACK_WAIT_MS = 750

/** What the meeting-audio check actually found. A blocked test did not listen, so it is not a hearing failure. */
export type MeetingAudioTestResult =
  | { state: 'passed' }
  | { state: 'failed'; reason: 'no-system-audio' }
  | { state: 'blocked'; reason: 'permission' | 'not-armed' | 'unavailable' }

function usableAudio(stream: MediaStream): boolean {
  return stream.getAudioTracks().some((track) => track.readyState !== 'ended')
}

function permissionError(error: unknown): boolean {
  const name = error instanceof Error ? error.name : ''
  return name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError'
}

/**
 * macOS attaches the system-audio track after the 1 fps video stream. Stopping that video track
 * before the audio track exists ends the ScreenCaptureKit session, so a one-shot check reports
 * failure for a capture Listen can use. Poll as well as addtrack: a stream with no event target
 * used to be reported as silence immediately.
 */
function waitForSystemAudio(stream: MediaStream): Promise<boolean> {
  if (usableAudio(stream)) return Promise.resolve(true)
  return new Promise((resolve) => {
    let poll: ReturnType<typeof setInterval> | undefined
    const finish = (value: boolean): void => {
      clearTimeout(timer)
      if (poll) clearInterval(poll)
      if (typeof stream.removeEventListener === 'function') stream.removeEventListener('addtrack', onAdd)
      resolve(value)
    }
    const onAdd = (): void => {
      if (usableAudio(stream)) finish(true)
    }
    if (typeof stream.addEventListener === 'function') stream.addEventListener('addtrack', onAdd)
    poll = setInterval(() => {
      if (usableAudio(stream)) finish(true)
    }, 50)
    const timer = setTimeout(() => finish(usableAudio(stream)), AUDIO_TRACK_WAIT_MS)
  })
}

/**
 * M2-0429: onboarding's real meeting-audio check. Arms the loopback, acquires it exactly the way Listen does,
 * and passes only when a live system-audio track came back. A capture that never started (permission,
 * arm refused, handler error) is blocked, not a hearing failure. Unlike a Listen session nothing consumes
 * the stream, so every track is stopped and the arm released on every path.
 */
export async function runLoopbackSelfTest(): Promise<MeetingAudioTestResult> {
  let sys: MediaStream | null = null
  try {
    const armed = await window.toto.armAudio(true, 'self-test')
    if (armed === false) return { state: 'blocked', reason: 'not-armed' }
    sys = await acquireLoopback()
    return (await waitForSystemAudio(sys))
      ? { state: 'passed' }
      : { state: 'failed', reason: 'no-system-audio' }
  } catch (error) {
    if (permissionError(error)) return { state: 'blocked', reason: 'permission' }
    return { state: 'blocked', reason: 'unavailable' }
  } finally {
    sys?.getTracks().forEach((t) => t.stop())
    await window.toto.armAudio(false, 'self-test').catch(() => {})
  }
}
