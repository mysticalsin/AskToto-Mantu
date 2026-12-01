import buttonClickAssetUrl from '../assets/button-click.mp3?inline'
import voiceToTextAssetUrl from '../assets/voice-to-text.mp3?inline'

/**
 * Subtle UI sound cues (bundled tactile button click + voice-to-text murmur + WebAudio cues).
 * Each cue spins up a short-lived AudioContext and closes it right after, so nothing stays resident.
 * Call sites gate on the user's `soundCues` setting; `uiSounds` (Interface sounds) gates everything here.
 */
type Cue = 'ready' | 'send' | 'error' | 'listen'

// Master gate for ALL interface sounds (click feedback + cues). Synced from the `uiSounds` setting by the
// app; when off, every sound in this module stays silent regardless of call site. Default on.
let soundsOn = true
export function setSoundsEnabled(on: boolean): void {
  soundsOn = on
}

// One reused AudioContext + pre-decoded AudioBuffers for click & voice-to-text feedback. Creating a fresh
// context per click would quickly hit Chromium's ~6-live-context cap on rapid clicking; a single shared context avoids that.
let clickCtx: AudioContext | null = null
let clickBuffer: AudioBuffer | null = null
let clickDecodePromise: Promise<AudioBuffer | null> | null = null
let voiceBuffer: AudioBuffer | null = null
let voiceDecodePromise: Promise<AudioBuffer | null> | null = null
const CLICK_ASSET_GAIN = 0.45
const VOICE_ASSET_GAIN = 0.55

function decodeDataUrlBytes(url: string): ArrayBuffer | null {
  const match = /^data:[^;,]+;base64,([A-Za-z0-9+/=]+)$/.exec(url)
  if (!match || typeof atob !== 'function') return null
  const bin = atob(match[1])
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes.buffer
}

function playDecodedBuffer(ctx: AudioContext, buffer: AudioBuffer, gainValue: number): void {
  const src = ctx.createBufferSource()
  src.buffer = buffer
  const gain = ctx.createGain()
  gain.gain.value = gainValue
  src.connect(gain).connect(ctx.destination)
  src.start(ctx.currentTime)
}

function decodeAssetOnce(ctx: AudioContext, url: string): Promise<AudioBuffer | null> {
  if (!url) return Promise.resolve(null)
  // Decode Vite-inlined data:audio/mpeg;base64 directly without fetch() so strict Electron CSP connect-src is never tripped.
  const inlineBytes = decodeDataUrlBytes(url)
  if (inlineBytes) {
    return ctx.decodeAudioData(inlineBytes.slice(0)).catch(() => null)
  }
  if (typeof fetch !== 'function') return Promise.resolve(null)
  return fetch(url)
    .then((res) => (res.ok ? res.arrayBuffer() : null))
    .then((arr) => (arr ? ctx.decodeAudioData(arr.slice(0)) : null))
    .catch(() => null)
}

function ensureClickBuffer(ctx: AudioContext): Promise<AudioBuffer | null> {
  if (clickBuffer) return Promise.resolve(clickBuffer)
  if (clickDecodePromise) return clickDecodePromise
  clickDecodePromise = decodeAssetOnce(ctx, buttonClickAssetUrl).then((decoded) => {
    if (decoded) clickBuffer = decoded
    return decoded
  })
  return clickDecodePromise
}

function ensureVoiceBuffer(ctx: AudioContext): Promise<AudioBuffer | null> {
  if (voiceBuffer) return Promise.resolve(voiceBuffer)
  if (voiceDecodePromise) return voiceDecodePromise
  voiceDecodePromise = decodeAssetOnce(ctx, voiceToTextAssetUrl).then((decoded) => {
    if (decoded) voiceBuffer = decoded
    return decoded
  })
  return voiceDecodePromise
}

function sharedClickCtx(): AudioContext | null {
  const AudioCtx =
    window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!AudioCtx) return null
  if (!clickCtx) clickCtx = new AudioCtx()
  if (clickCtx.state === 'suspended') void clickCtx.resume()
  return clickCtx
}

/** Tactile tap contract — not an 880Hz sine beep. Body stays under 500Hz. */
export const CLICK_BODY_HZ = 210
export const CLICK_OVERTONE_RATIO = 2.4
export const CLICK_DURATION_S = 0.055
export const CLICK_PEAK = 0.032

/** Crisp tactile click sound (bundled MP3 decoded once into WebAudio, with quiet synthesized fallback). Gated by the master setting. */
export function playClick(): void {
  if (!soundsOn) return
  try {
    const ctx = sharedClickCtx()
    if (!ctx) return

    if (clickBuffer) {
      playDecodedBuffer(ctx, clickBuffer, CLICK_ASSET_GAIN)
      return
    }

    if (buttonClickAssetUrl) {
      void ensureClickBuffer(ctx).then((decoded) => {
        if (decoded && soundsOn) playDecodedBuffer(ctx, decoded, CLICK_ASSET_GAIN)
      })
      return
    }

    const t0 = ctx.currentTime
    const dur = CLICK_DURATION_S
    const peak = CLICK_PEAK

    const noiseLen = Math.max(1, Math.floor(ctx.sampleRate * 0.012))
    const buf = ctx.createBuffer(1, noiseLen, ctx.sampleRate)
    const data = buf.getChannelData(0)
    for (let i = 0; i < noiseLen; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / noiseLen)
    const noise = ctx.createBufferSource()
    noise.buffer = buf
    const noiseGain = ctx.createGain()
    noiseGain.gain.setValueAtTime(peak * 0.28, t0)
    noiseGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.018)
    noise.connect(noiseGain).connect(ctx.destination)
    noise.start(t0)

    const body = ctx.createOscillator()
    body.type = 'triangle'
    body.frequency.value = CLICK_BODY_HZ
    const bodyGain = ctx.createGain()
    bodyGain.gain.setValueAtTime(0.0001, t0)
    bodyGain.gain.linearRampToValueAtTime(peak * 0.7, t0 + 0.004)
    bodyGain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur)
    body.connect(bodyGain).connect(ctx.destination)
    body.start(t0)
    body.stop(t0 + dur + 0.01)

    const over = ctx.createOscillator()
    over.type = 'sine'
    over.frequency.value = CLICK_BODY_HZ * CLICK_OVERTONE_RATIO
    const overGain = ctx.createGain()
    overGain.gain.setValueAtTime(0.0001, t0)
    overGain.gain.linearRampToValueAtTime(peak * 0.15, t0 + 0.003)
    overGain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur * 0.7)
    over.connect(overGain).connect(ctx.destination)
    over.start(t0)
    over.stop(t0 + dur)
  } catch {
    /* audio unavailable — stay silent */
  }
}

/** Voice actions "I'm listening" tap (V05): softer and lower than playClick, body under 500 Hz, no sine beep. */
export const LISTEN_BODY_HZ = 170
export const LISTEN_DURATION_S = 0.09
export const LISTEN_PEAK = 0.022

export function playCue(kind: Cue): void {
  if (!soundsOn) return
  if (kind === 'listen' && voiceToTextAssetUrl) {
    try {
      const ctx = sharedClickCtx()
      if (ctx) {
        if (voiceBuffer) {
          playDecodedBuffer(ctx, voiceBuffer, VOICE_ASSET_GAIN)
          return
        }
        void ensureVoiceBuffer(ctx).then((decoded) => {
          if (decoded && soundsOn) playDecodedBuffer(ctx, decoded, VOICE_ASSET_GAIN)
        })
        return
      }
    } catch {
      /* fall back to WebAudio listen cue below */
    }
  }
  try {
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return
    const ctx = new AudioCtx()
    const t0 = ctx.currentTime

    const tone = (freq: number, start: number, dur: number, peak: number): void => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.value = freq
      gain.gain.setValueAtTime(0.0001, t0 + start)
      gain.gain.linearRampToValueAtTime(peak, t0 + start + 0.012)
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + start + dur)
      osc.connect(gain).connect(ctx.destination)
      osc.start(t0 + start)
      osc.stop(t0 + start + dur + 0.02)
    }

    if (kind === 'listen') {
      // A dark, rounded tap: triangle body with a slow attack, so the hold reads as "on" without a beep.
      const body = ctx.createOscillator()
      const gain = ctx.createGain()
      body.type = 'triangle'
      body.frequency.value = LISTEN_BODY_HZ
      gain.gain.setValueAtTime(0.0001, t0)
      gain.gain.linearRampToValueAtTime(LISTEN_PEAK, t0 + 0.012)
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + LISTEN_DURATION_S)
      body.connect(gain).connect(ctx.destination)
      body.start(t0)
      body.stop(t0 + LISTEN_DURATION_S + 0.02)
    } else if (kind === 'ready') {
      // soft two-note rise — "your answer is ready"
      tone(659.25, 0, 0.13, 0.05)
      tone(987.77, 0.075, 0.17, 0.045)
    } else if (kind === 'send') {
      tone(523.25, 0, 0.07, 0.03)
    } else {
      // gentle descending pair — non-alarming error cue
      tone(311.13, 0, 0.18, 0.045)
      tone(233.08, 0.085, 0.2, 0.045)
    }

    // Close shortly after the longest cue (~0.28s) so the context never lingers.
    setTimeout(() => void ctx.close().catch(() => {}), 500)
  } catch {
    /* audio unavailable — stay silent */
  }
}
