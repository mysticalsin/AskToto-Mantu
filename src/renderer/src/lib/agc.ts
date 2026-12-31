/**
 * Level normaliser for the live-transcription worklet (both channels, 16 kHz mono, one render quantum at a time).
 *
 * Why it exists: the speech model and the worklet's absolute floors (EMIT_RMS, the VAD thresholds) only see speech
 * that is already near a normal level. A quiet far-end speaker on the system-audio channel (the channel only had a
 * fixed 3x boost) or a quiet microphone never reaches the decoder: on 40 read-speech clips recorded at a typical
 * quiet level 26 produced no window at all and WER was 68%. This stage lifts speech to a target level before the
 * floors and the VAD look at it.
 *
 * Design, all of it to avoid lifting silence into hallucinated text:
 *  - never attenuates (minimum gain 1): a source that is already at a normal level is passed through unchanged, so
 *    the microphone's own automatic gain keeps working and nothing that worked before changes;
 *  - the gain follows the level of ACTIVE frames only (a frame counts as speech when it is clearly above a tracked
 *    noise floor and above an absolute floor), with a fast attack and slow release, so pauses and silence do not
 *    drag the gain around;
 *  - with `followQuieter`, a voice far quieter than the last one, heard after a pause, is followed at once: the slow
 *    release alone leaves a second person under the worklet's floors for the whole of their turn. Call audio only:
 *    on the microphone the far quieter thing after the user's own voice is often the far end's echo, which must stay
 *    under those floors;
 *  - noise-floor aware: outside speech the gain is capped so the amplified noise floor never exceeds NOISE_CAP,
 *    which is below the worklet's emit gate, so a quiet room or a fan is not lifted into a window;
 *  - a soft peak limiter keeps loud transients (a cough, a door) from clipping after the lift.
 *
 * Same transplant contract as makeVad: pure, self-contained (Math + literals only), embedded into the AudioWorklet
 * source string via `.toString()` and unit-tested here as ONE definition.
 */
export function makeAgc(followQuieter = false): {
  process(buf: Float32Array, n: number): void
  gain(): number
  floor(): number
} {
  const TARGET_RMS = 0.12 // speech is lifted to this RMS (about -18 dBFS); measured best on real speech (docs/asr/QUALITY.md)
  const MAX_GAIN = 80 // +38 dB: enough for -60 dBFS speech
  const ACTIVE_FLOOR = 0.0002 // frames below this (-74 dBFS) are never speech
  const ACTIVE_RATIO = 3 // a speech frame is at least ~10 dB above the noise floor
  const BLOCK = 4096 // the noise floor is the minimum frame level over the last four blocks (about one second)
  const NOISE_CAP = 0.003 // the amplified noise floor stays under this, below the worklet's 0.005 emit gate
  const WARM_FRAMES = 40 // the first 0.3 s of speech snaps the gain instead of ramping (the first words count)
  const PAUSE_FRAMES = 50 // 0.4 s without speech (128-sample quanta) ends a turn
  const QUIETER = 8 // a new turn whose loudest frame is 9 dB under the level held is another, quieter voice
  const LIMIT = 0.9
  const SAFE_PEAK = 0.8 // the gain never lifts a frame's peak past this; only a transient reaches the soft limiter
  const ring = [Infinity, Infinity, Infinity, Infinity] // minimum smoothed level of each recent block
  let ringAt = 0
  let blocks = 0
  let blockMin = Infinity
  let blockSamples = 0
  let floor = 0.0002 // noise-floor estimate: a steady sound sits on it, speech has dips well under its own level
  let smooth = -1 // lightly smoothed frame RMS, for the floor tracker only
  let power = 0 // mean-square level of active frames
  let activeFrames = 0
  let pause = 0 // frames without speech since the last one with it
  let turnFrames = 0 // speech frames of the turn that followed the last pause
  let turnTop = 0 // mean square of its loudest frame
  let target = 1
  let gain = 1 // gain applied to speech
  let applied = 1 // gain actually applied on the last quantum (speech gain or the noise-capped one)

  return {
    process(buf: Float32Array, n: number): void {
      if (n <= 0) return
      let sum = 0
      let peak = 0
      for (let i = 0; i < n; i++) {
        sum += buf[i] * buf[i]
        const a = buf[i] < 0 ? -buf[i] : buf[i]
        if (a > peak) peak = a
      }
      const rms = Math.sqrt(sum / n)

      smooth = smooth < 0 ? rms : smooth + (rms - smooth) * 0.3
      blockMin = Math.min(blockMin, smooth)
      blockSamples += n
      if (blockSamples >= BLOCK) {
        ring[ringAt] = blockMin
        ringAt = (ringAt + 1) % ring.length
        blocks++
        blockMin = Infinity
        blockSamples = 0
      }
      floor = Math.max(1e-6, Math.min(blockMin, ring[0], ring[1], ring[2], ring[3]))

      // Nothing counts as speech until the first block has set a floor: a steady sound that is already running when the
      // stream opens (a fan, a hum) must not be taken for speech and lifted.
      const active = blocks > 0 && rms > Math.max(ACTIVE_FLOOR, floor * ACTIVE_RATIO)
      if (active) {
        const sq = rms * rms
        // The level jumps up at once while the gain is still warming up, so the first (quietest) frames of a word cannot
        // set an enormous gain that then clips the rest of it.
        power =
          activeFrames === 0
            ? sq
            : power + (sq - power) * (sq > power ? (activeFrames <= WARM_FRAMES ? 1 : 0.15) : 0.004)
        activeFrames++
        if (pause >= PAUSE_FRAMES) {
          turnFrames = 0
          turnTop = 0
        }
        pause = 0
        turnTop = Math.max(turnTop, sq)
        const quieter = followQuieter && ++turnFrames === WARM_FRAMES && turnTop * QUIETER < power
        if (quieter) power = turnTop
        target = Math.min(MAX_GAIN, Math.max(1, TARGET_RMS / Math.sqrt(power)))
        if (activeFrames <= WARM_FRAMES || quieter) gain = target
        else gain += (target - gain) * (target > gain ? 0.002 : 0.05)
      } else pause++

      // Fast attack: a louder voice after a quiet one (the gain is held through pauses) is brought down at once, so the
      // limiter below only ever sees the odd transient, not a whole word.
      if (peak * gain > SAFE_PEAK) gain = Math.max(1, SAFE_PEAK / peak)
      const wanted = active ? gain : Math.max(1, Math.min(gain, NOISE_CAP / floor))
      let next = applied + (wanted - applied) * (wanted > applied ? 0.5 : 0.05)
      if (peak * next > SAFE_PEAK) next = Math.max(1, SAFE_PEAK / peak)
      const from = applied
      applied = next
      for (let i = 0; i < n; i++) {
        const g = from + ((next - from) * (i + 1)) / n
        let x = buf[i] * g
        const a = x < 0 ? -x : x
        if (a > LIMIT) x = (x < 0 ? -1 : 1) * (LIMIT + (1 - LIMIT) * Math.tanh((a - LIMIT) / (1 - LIMIT)))
        buf[i] = x
      }
    },
    gain: () => applied,
    floor: () => floor
  }
}
