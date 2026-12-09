/**
 * The dictation HUD's pure logic: the short pre-roll the page keeps while the microphone is warm, the level meter's
 * bars (classic 7-bar, 15-bar Gaussian bell waveform, 8 caret aperture micro-dots, 17 bezel-slit segments),
 * formatting helpers for memory whispers, paste recovery hints, and meeting dock clocks, and error mapping.
 * No DOM, so every function is directly unit-tested.
 */
import {
  HUD_ARM_AUDIO_MS,
  HUD_PRE_ROLL_MS,
  HUD_SAMPLE_RATE,
  type DictationHudView,
  type HudFailureReason,
  type HudViewState,
  type MemoryWhisperPayload,
  type PasteHintPayload
} from '@shared/dictation-hud'

/**
 * The newest frames, bounded by duration. While the microphone is only warm, frames older than `maxAgeMs` are
 * history. While the dictation key is down, speech from that key-down is kept up to `capMs`, because the focused
 * field can take longer than the warm pre-roll to bind.
 */
export class PreRollRing {
  readonly #frames: Array<{ at: number; samples: Float32Array }> = []
  #samples = 0
  /** When the key went down. A renew does not move it. Null while nobody is holding the key. */
  #armAt: number | null = null
  readonly #maxSamples: number
  readonly #capMs: number

  constructor(
    private readonly maxAgeMs = HUD_PRE_ROLL_MS,
    sampleRate = HUD_SAMPLE_RATE,
    capMs = HUD_ARM_AUDIO_MS
  ) {
    this.#maxSamples = Math.ceil((maxAgeMs / 1000) * sampleRate)
    this.#capMs = capMs
  }

  /** Remember this key-down. Calling it again while the key is still down does not move the start. */
  arm(at: number): void {
    if (this.#armAt === null) this.#armAt = at
  }

  disarm(): void {
    this.#armAt = null
  }

  push(samples: Float32Array, now: number): void {
    this.#frames.push({ at: now, samples })
    this.#samples += samples.length
    if (this.#armAt === null) {
      while (this.#frames.length > 1 && this.#samples - (this.#frames[0]?.samples.length ?? 0) >= this.#maxSamples) {
        this.#samples -= this.#frames.shift()?.samples.length ?? 0
      }
      return
    }
    const oldest = Math.max(this.#armAt - this.maxAgeMs, now - this.#capMs)
    while (this.#frames.length > 1 && (this.#frames[0]?.at ?? Infinity) < oldest) {
      this.#samples -= this.#frames.shift()?.samples.length ?? 0
    }
  }

  /** The frames still inside the window at `now`, oldest first. The ring is emptied. */
  drain(now: number): Float32Array[] {
    const oldest =
      this.#armAt === null ? now - this.maxAgeMs * 2 : Math.max(this.#armAt - this.maxAgeMs, now - this.#capMs)
    const fresh = this.#frames.filter((frame) => frame.at >= oldest).map((frame) => frame.samples)
    this.clear()
    return fresh
  }

  clear(): void {
    this.#frames.length = 0
    this.#samples = 0
  }

  get size(): number {
    return this.#frames.length
  }
}

export const METER_BARS = 7
export const GLASS_PILL_BARS = 15
export const CARET_DOTS = 8
export const SLIT_SEGMENTS = 17
export const SPINNER_DOTS = 7
export const CIRCLE_TICKS = 18
export const SLIVER_DOTS = 5
export const CHAMFER_INNER_DOTS = 4
export const CHAMFER_OUTER_DOTS = 6
export const POOF_PARTICLES = 8

/** Bar heights (0.15..1) from a rolling level history, newest on the right, so the meter reads as a waveform. */
export function meterBars(history: readonly number[], bars = METER_BARS): number[] {
  const out: number[] = []
  for (let i = 0; i < bars; i++) {
    const level = history[history.length - bars + i] ?? 0
    out.push(Math.round((0.15 + 0.85 * Math.min(1, Math.max(0, level))) * 100) / 100)
  }
  return out
}

/**
 * 15-bar Gaussian bell waveform driven by the 64 ms RMS `hudLevel` stream (R3 & R4 Meeting Edge Dock).
 * Peaks gently toward the center so quiet speech reads smoothly without harsh flat edges.
 */
export function gaussianWaveformBars(history: readonly number[], bars = GLASS_PILL_BARS): number[] {
  const out: number[] = []
  const center = (bars - 1) / 2
  const sigma = bars / 3.4
  for (let i = 0; i < bars; i++) {
    const raw = history[history.length - bars + i] ?? 0
    const clamped = Math.min(1, Math.max(0, raw))
    const dist = (i - center) / sigma
    const envelope = Math.exp(-0.5 * dist * dist)
    const weighted = clamped * (0.45 + 0.55 * envelope)
    out.push(Math.round((0.14 + 0.86 * weighted) * 100) / 100)
  }
  return out
}

/** 8 audio-reactive micro-dot scales (0.45..1.45) arranged around the 16x16 Caret Dot aperture (R2). */
export function caretMicroDots(level: number, phase = 0, count = CARET_DOTS): number[] {
  const energy = Math.min(1, Math.max(0, Number.isFinite(level) ? level : 0))
  const out: number[] = []
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * Math.PI * 2 + phase
    const wave = 0.5 + 0.5 * Math.sin(angle * 2)
    const scale = 0.55 + energy * (0.45 + 0.45 * wave)
    out.push(Math.round(scale * 100) / 100)
  }
  return out
}

/** 17 micro-segment intensities (0.18..1) for the 68x3 bottom-bezel hairline slit (R4). */
export function slitSegments(history: readonly number[], count = SLIT_SEGMENTS): number[] {
  return gaussianWaveformBars(history, count).map((v) => Math.round(Math.min(1, Math.max(0.18, v)) * 100) / 100)
}

/** 18 radial voice-reactive perimeter tick scales (0.28..1) around the Floating Glass Circle (V3). */
export function circleRadialTicks(level: number, phase = 0, count = CIRCLE_TICKS): number[] {
  const energy = Math.min(1, Math.max(0, Number.isFinite(level) ? level : 0))
  const out: number[] = []
  for (let i = 0; i < count; i++) {
    const theta = (i / count) * Math.PI * 2 + phase
    const harmonic = 0.5 + 0.35 * Math.sin(theta * 3) + 0.15 * Math.cos(theta * 5 - phase)
    const scale = 0.28 + energy * (0.22 + 0.5 * harmonic)
    out.push(Math.round(Math.min(1, Math.max(0.28, scale)) * 100) / 100)
  }
  return out
}

/** 5 vertical audio dot intensities (0.2..1) for the Left Margin Sliver (V4). */
export function sliverDots(history: readonly number[], count = SLIVER_DOTS): number[] {
  return gaussianWaveformBars(history, count).map((v) => Math.round(Math.min(1, Math.max(0.2, v)) * 100) / 100)
}

/** Concentric dot-arc intensities (4 inner + 6 outer) for the bottom-left Corner Chamfer (V4). */
export function chamferArcDots(
  level: number,
  phase = 0
): { readonly inner: number[]; readonly outer: number[] } {
  const energy = Math.min(1, Math.max(0, Number.isFinite(level) ? level : 0))
  const build = (count: number, offset: number): number[] => {
    const out: number[] = []
    for (let i = 0; i < count; i++) {
      const wave = 0.5 + 0.5 * Math.sin((i / Math.max(1, count - 1)) * Math.PI + phase + offset)
      out.push(Math.round((0.35 + energy * (0.25 + 0.4 * wave)) * 100) / 100)
    }
    return out
  }
  return {
    inner: build(CHAMFER_INNER_DOTS, 0),
    outer: build(CHAMFER_OUTER_DOTS, 0.9)
  }
}

/** Tabular clock string (`00:00` or `1:02:05`) for the Meeting Screen Edge Dock (R4). */
export function formatElapsedClock(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0
  const hrs = Math.floor(safe / 3600)
  const mins = Math.floor((safe % 3600) / 60)
  const secs = safe % 60
  const mm = String(mins).padStart(2, '0')
  const ss = String(secs).padStart(2, '0')
  return hrs > 0 ? `${hrs}:${mm}:${ss}` : `${mm}:${ss}`
}

function trimShort(value: string, max: number): string {
  const clean = value.trim().replace(/\s+/g, ' ')
  return clean.length <= max ? clean : `${clean.slice(0, max - 1)}...`
}

/** Compact caret-side memory whisper label (`"heard -> written"`, R7). */
export function formatMemoryWhisper(whisper: MemoryWhisperPayload): string {
  return `${trimShort(whisper.heard, 22)} -> ${trimShort(whisper.written, 22)}`
}

/** Non-activating paste recovery hint label (`"Copied. Press Cmd+V"` / `"Copied. Press Ctrl+V"`, R7). */
export function formatPasteHint(hint: PasteHintPayload): string {
  return `Copied. Press ${hint.shortcut}`
}

const LABELS: Readonly<Record<HudViewState, string>> = {
  starting: 'Getting ready',
  listening: 'Listening',
  thinking: 'Writing it down',
  inserting: 'Typing',
  done: 'Done',
  failed: 'Not typed'
}

/** The words next to the meter. A failure shows its own sentence; every other state a fixed word. */
export function viewLabel(view: DictationHudView): string {
  if (view.state === 'failed' && view.message) return view.message
  return LABELS[view.state]
}

/** What a failed getUserMedia means, from the error's name only. */
export function failureForError(error: unknown): HudFailureReason {
  const name = typeof (error as { name?: unknown } | null)?.name === 'string' ? (error as { name: string }).name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') return 'denied'
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError') return 'missing'
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') return 'busy'
  return 'unavailable'
}

export type PreviewTokenKind = 'stable' | 'entered' | 'snapped'

export interface PreviewToken {
  text: string
  kind: PreviewTokenKind
}

const ITN_TOKEN_RE = /[€$£¥%]|\d+:\d+|\d+[.,/-]\d+|\b\d{2,}\b/
const TRAILING_PUNCT_RE = /[.!?,;:]+$/

/** True for tokens carrying ITN-formatted numbers, currency, percentages, dates, or times. */
export function isFormattedItnToken(token: string): boolean {
  const clean = token.trim()
  if (!clean) return false
  return ITN_TOKEN_RE.test(clean)
}

function isPunctuationUpgrade(prevToken: string, nextToken: string): boolean {
  if (prevToken === nextToken) return false
  const nextPunct = nextToken.match(TRAILING_PUNCT_RE)?.[0] ?? ''
  if (!nextPunct) return false
  const prevPunct = prevToken.match(TRAILING_PUNCT_RE)?.[0] ?? ''
  if (nextPunct === prevPunct) return false
  const prevBase = prevToken.replace(TRAILING_PUNCT_RE, '').toLowerCase()
  const nextBase = nextToken.replace(TRAILING_PUNCT_RE, '').toLowerCase()
  return prevBase.length > 0 && prevBase === nextBase
}

/**
 * Classifies live dictation preview tokens against the previous preview string:
 * unchanged leading tokens stay 'stable', newly spoken words are 'entered', and
 * tokens locked in by ITN formatting or trailing punctuation upgrades are 'snapped'.
 */
export function diffFormattedTokens(prev: string, next: string): PreviewToken[] {
  const nextClean = next.trim()
  if (!nextClean) return []
  const nextTokens = nextClean.split(/\s+/)
  const prevClean = prev.trim()
  const prevTokens = prevClean ? prevClean.split(/\s+/) : []

  let prefix = 0
  const minLen = Math.min(prevTokens.length, nextTokens.length)
  while (prefix < minLen && prevTokens[prefix] === nextTokens[prefix]) {
    prefix += 1
  }

  const out: PreviewToken[] = []
  for (let i = 0; i < nextTokens.length; i++) {
    const text = nextTokens[i]!
    if (i < prefix) {
      out.push({ text, kind: 'stable' })
      continue
    }
    if (i < prevTokens.length) {
      const prevToken = prevTokens[i]!
      const snapped = isFormattedItnToken(text) || isPunctuationUpgrade(prevToken, text)
      out.push({ text, kind: snapped ? 'snapped' : 'entered' })
      continue
    }
    out.push({ text, kind: isFormattedItnToken(text) ? 'snapped' : 'entered' })
  }
  return out
}
