/**
 * A tray or keyboard quit while captured speech has no text yet asks first: the audio exists only in the renderer's
 * memory, and the quit flush waits a few seconds at most.
 */
import { showOverlayMessageBox } from './overlay-native-dialog'

const WAITING = 'window.__metisQuitAccepted ? 0 : window.__metisWaitingSpeechSeconds || 0'
/** A renderer that cannot answer must not hold the app open. */
const ANSWER_MS = 1_000

type QuitWindow = { isDestroyed(): boolean; webContents: object } | null

let accepted = false
let asking = false

async function waitingSeconds(run: (code: string) => Promise<unknown>): Promise<number> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const silent = new Promise<number>((resolve) => {
    timer = setTimeout(() => resolve(0), ANSWER_MS)
  })
  try {
    return Number(await Promise.race([run(WAITING), silent])) || 0
  } catch {
    return 0
  } finally {
    clearTimeout(timer)
  }
}

async function confirmLoss(seconds: number): Promise<boolean> {
  const { response } = await showOverlayMessageBox({
    type: 'warning',
    message: `About ${seconds} seconds of speech are not transcribed yet and will be lost if you quit.`,
    buttons: ['Keep Métis open', 'Quit anyway'],
    defaultId: 0,
    cancelId: 0
  })
  return response === 1
}

/** True when this quit is held: it was prevented, and `quit` is called again if nothing is lost or the person agrees. */
export function holdQuitForWaitingSpeech(
  event: { preventDefault(): void },
  window: QuitWindow,
  meetingPending: () => boolean,
  quit: () => void
): boolean {
  if (asking) {
    event.preventDefault()
    return true
  }
  if (accepted || !window || window.isDestroyed()) return false
  const contents = window.webContents as { executeJavaScript?: (code: string) => Promise<unknown> }
  if (typeof contents.executeJavaScript !== 'function' || !meetingPending()) return false
  event.preventDefault()
  asking = true
  void (async () => {
    const seconds = await waitingSeconds((code) => contents.executeJavaScript!(code))
    const leave = seconds < 1 || (await confirmLoss(seconds).catch(() => true))
    asking = false
    if (!leave) return
    accepted = true
    quit()
  })()
  return true
}
