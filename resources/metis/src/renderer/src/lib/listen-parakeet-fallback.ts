/** One Parakeet window, then Whisper for that window only. The session engine stays on Parakeet. */

const PARAKEET_ATTEMPTS = 2

export type WhisperWindowFn = (pcm: Float32Array) => Promise<{ text: string } | string>

export type ParakeetWindowFallbackResult<T> =
  | { ok: true; engine: 'parakeet'; text: string; value: T }
  | { ok: true; engine: 'whisper-window-fallback'; text: string; value?: undefined }
  | { ok: false; text: ''; value?: undefined }

let consecutiveFallbacks = 0
let whisperWaiter: ((text: string) => void) | null = null
let whisperTimer: ReturnType<typeof setTimeout> | null = null

export function resetParakeetWindowFallbackSession(): void {
  consecutiveFallbacks = 0
  const wake = whisperWaiter
  whisperWaiter = null
  if (whisperTimer) clearTimeout(whisperTimer)
  whisperTimer = null
  wake?.('')
}

/** Settles a one-window Whisper decode posted to the existing worker. Returns true when one was waiting. */
export function consumeWhisperWindowFallback(text: string): boolean {
  const wake = whisperWaiter
  if (!wake) return false
  whisperWaiter = null
  if (whisperTimer) clearTimeout(whisperTimer)
  whisperTimer = null
  wake(text)
  return true
}

/** Uses a worker that is already loaded. Copies PCM so the caller's buffer stays intact. */
export function whisperWindowTranscriber(worker: Pick<Worker, 'postMessage'>): WhisperWindowFn {
  return (pcm) =>
    new Promise((resolve, reject) => {
      if (whisperTimer) clearTimeout(whisperTimer)
      whisperTimer = setTimeout(() => {
        whisperWaiter = null
        whisperTimer = null
        reject(new Error('whisper window timed out'))
      }, 8_000)
      whisperWaiter = (text) => resolve({ text })
      const copy = pcm.slice()
      worker.postMessage(
        { type: 'audio', audio: copy, speaker: 'you', partial: false, holdForPin: 0 },
        [copy.buffer]
      )
    })
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object' && 'text' in value) {
    const text = (value as { text?: unknown }).text
    if (typeof text === 'string') return text
  }
  return ''
}

async function attemptOnce<T>(run: () => Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('parakeet feed timed out')), timeoutMs)
    })
    return await Promise.race([run(), timeout])
  } finally {
    clearTimeout(timer)
  }
}

export async function transcribeParakeetWindowWithFallback<T>(args: {
  pcm: Float32Array
  transcribeParakeet: () => Promise<T>
  transcribeWhisper: WhisperWindowFn | null
  timeoutMs: number
  maxConsecutive?: number
}): Promise<ParakeetWindowFallbackResult<T>> {
  const cap = args.maxConsecutive ?? 3
  let error: unknown
  for (let attempt = 0; attempt < PARAKEET_ATTEMPTS; attempt += 1) {
    try {
      const value = await attemptOnce(args.transcribeParakeet, args.timeoutMs)
      consecutiveFallbacks = 0
      return { ok: true, engine: 'parakeet', text: textOf(value), value }
    } catch (caught) {
      error = caught
    }
  }
  if (!args.transcribeWhisper || consecutiveFallbacks >= cap) {
    return { ok: false, text: '' }
  }
  consecutiveFallbacks += 1
  try {
    const spoken = await args.transcribeWhisper(args.pcm)
    const text = textOf(spoken).trim()
    if (!text) return { ok: false, text: '' }
    return { ok: true, engine: 'whisper-window-fallback', text }
  } catch {
    return { ok: false, text: '' }
  }
}
