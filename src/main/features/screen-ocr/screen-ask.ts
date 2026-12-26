/**
 * Turns a vision ask that carries pixels into an answer grounded in on-device text.
 * The image is always removed. A model never receives the frame.
 */
import { redactSecrets } from '@shared/redact'
import { NO_SCREEN_TEXT_MESSAGE } from './empty-screen'
import { tilesChanged, type FramePrint } from './frame-fingerprint'
import { DEFAULT_SCREEN_PROMPT } from './vision-fallback'

/** A matching ring entry this fresh is served as-is. Older than this, the ask reads the frame it brought. */
export const RING_SERVE_MS = 3_000

/** Raw base64 for the on-device reader. A pasted image arrives as a data: URL; the prefix is not pixels. */
export function imageBytes(image: string): string {
  const trimmed = image.trim()
  const marker = ';base64,'
  const at = trimmed.toLowerCase().indexOf(marker)
  const isData = trimmed.slice(0, 5).toLowerCase() === 'data:'
  const payload = isData && at !== -1 ? trimmed.slice(at + marker.length) : trimmed
  return payload.replace(/\s+/g, '')
}

export interface GroundRequest {
  mode: string
  prompt: string
  image?: string
  screenContext?: string
  aboutScreen?: true
}

export interface GroundSnap {
  text: string
  confirmedAt: number
  print?: FramePrint | null
}

export interface GroundDeps {
  read(image: string): Promise<string | null>
  latest(): GroundSnap | null
  /** Luma print of the ask's own frame. Missing or mismatched prints are read, never served. */
  framePrint?: (image: string) => FramePrint | null | Promise<FramePrint | null>
  redact: boolean
  log(message: string): void
  now?: () => number
}

function printable(value: FramePrint | null | undefined): value is FramePrint {
  return !!value && value.tiles.length > 0
}

/**
 * Every provider, including one flagged vision-capable, is grounded from on-device text.
 * The flag is ignored: no model receives the image.
 */
export async function groundProviderImage(
  req: GroundRequest,
  _providerVision: boolean,
  deps: GroundDeps
): Promise<boolean> {
  return groundScreenAsk(req, deps)
}

export async function groundScreenAsk(req: GroundRequest, deps: GroundDeps): Promise<boolean> {
  if (req.mode !== 'vision' || !req.image) return false
  const payload = imageBytes(req.image)
  const now = deps.now?.() ?? Date.now()
  const snap = deps.latest()
  const young = !!snap && snap.text.trim().length > 0 && now - snap.confirmedAt <= RING_SERVE_MS
  let same = false
  if (young && snap && printable(snap.print) && deps.framePrint) {
    try {
      const askPrint = await deps.framePrint(payload)
      same = printable(askPrint) && tilesChanged(snap.print, askPrint).length === 0
    } catch {
      same = false
    }
  }
  let text = ''
  if (same && snap) {
    text = snap.text
  } else {
    try {
      text = (await deps.read(payload)) ?? ''
    } catch (err) {
      deps.log(`[screen-ocr] read failed: ${err instanceof Error ? err.name : 'error'}`)
      text = ''
    }
  }
  if (deps.redact && text.trim()) text = redactSecrets(text)
  const usable = text.trim()
  req.mode = 'answer'
  req.aboutScreen = true
  delete req.image
  req.screenContext = usable || NO_SCREEN_TEXT_MESSAGE
  if (!req.prompt.trim()) req.prompt = DEFAULT_SCREEN_PROMPT
  return true
}

export interface ScreenTextRequest {
  mode: string
  prompt?: string
  image?: string
  screenContext?: string
  history?: readonly unknown[]
}

/** Told to the model when only the words of a screen with a chart or picture reach it. */
export const PICTURE_UNSEEN_NOTE =
  'The screen also shows a chart or picture. Only its text was read. If the answer depends on the picture itself, say so instead of guessing.'

/**
 * The last capture as text for a follow-up in the same thread. One slot, no pixels.
 * An empty read clears it. A first question (no history) and an ask that already has a screen get nothing.
 */
export function createScreenTextMemory(opts: { now?: () => number; ttlMs?: number } = {}): {
  remember(text: string | undefined): void
  apply(req: ScreenTextRequest, redact: boolean): boolean
  /** Keeps a note with the slot it was added to, so a follow-up carries it too. */
  annotate(text: string, note: string): void
  forget(): void
} {
  const now = opts.now ?? (() => Date.now())
  const ttlMs = opts.ttlMs ?? 120_000
  let slot: { text: string; at: number } | null = null
  return {
    remember(text) {
      if (!text || !text.trim() || text === NO_SCREEN_TEXT_MESSAGE) {
        slot = null
        return
      }
      slot = { text, at: now() }
    },
    apply(req, redact) {
      if (!slot || req.mode !== 'answer' || req.image || req.screenContext || !req.history?.length) return false
      if (now() - slot.at > ttlMs) {
        slot = null
        return false
      }
      req.screenContext = redact ? redactSecrets(slot.text) : slot.text
      return true
    },
    annotate(text, note) {
      if (slot && text.startsWith(slot.text)) slot.text = `${slot.text}\n\n${note}`
    },
    forget() {
      slot = null
    }
  }
}

/** True when this ask itself asked to see the screen (vision, or wantsScreenContext). A typed question does not. */
export function askedForScreen(req: { mode?: string; wantsScreenContext?: boolean }): boolean {
  return req.mode === 'vision' || req.wantsScreenContext === true
}

/**
 * What follow-up may report to `ambient || followUp`. `false` is a miss (the ask asked, nothing attached).
 * Nothing attached to a question that did not ask is `undefined`: no verdict, not a capture failure.
 */
export function followUpVerdict(attached: boolean, asked: boolean): boolean | undefined {
  if (attached) return true
  return asked ? false : undefined
}
