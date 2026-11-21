import { acquireLoopback } from './listen'

const AUDIO_TRACK_WAIT_MS = 750

function usableAudio(stream: MediaStream): boolean {
  return stream.getAudioTracks().some((track) => track.readyState !== 'ended')
}

/**
 * macOS attaches the system-audio track after the 1 fps video stream. Stopping that video track
 * before the audio track exists ends the ScreenCaptureKit session, so a one-shot check reports
 * failure for a capture Listen can use.
 */
function waitForSystemAudio(stream: MediaStream): Promise<boolean> {
  if (usableAudio(stream)) return Promise.resolve(true)
  if (typeof stream.addEventListener !== 'function') return Promise.resolve(false)
  return new Promise((resolve) => {
    const finish = (value: boolean): void => {
      clearTimeout(timer)
      stream.removeEventListener('addtrack', onAdd)
      resolve(value)
    }
    const onAdd = (): void => {
      if (usableAudio(stream)) finish(true)
    }
    const timer = setTimeout(() => finish(usableAudio(stream)), AUDIO_TRACK_WAIT_MS)
    stream.addEventListener('addtrack', onAdd)
  })
}

/**
 * M2-0429: onboarding's real meeting-audio check. Arms the loopback, acquires it exactly the way Listen does,
 * and passes only when a live system-audio track came back. Unlike a Listen session nothing consumes the
 * stream, so every track is stopped and the arm released on every path: nothing keeps capturing afterwards.
 */
export async function runLoopbackSelfTest(): Promise<boolean> {
  let sys: MediaStream | null = null
  try {
    await window.toto.armAudio(true)
    sys = await acquireLoopback()
    return await waitForSystemAudio(sys)
  } catch {
    return false
  } finally {
    sys?.getTracks().forEach((t) => t.stop())
    await window.toto.armAudio(false).catch(() => {})
  }
}
