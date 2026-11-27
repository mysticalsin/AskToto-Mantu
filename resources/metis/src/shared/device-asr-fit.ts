/**
 * Which on-device speech model fits the machine Métis is running on.
 *
 * A fresh install still defaults to Parakeet (`preferredFreshAsrEngine`). This check is the measured
 * one: speed is the real-time factor of a decode, accuracy is word overlap with a known fixture, and
 * the quality of a live meeting is whether that decode finishes before the next window is due.
 * Deepgram Nova-3 is not an installed model. It is named only when every measured on-device engine
 * is falling behind and a broker is available.
 */
import { parakeetCoversLanguage } from './parakeet-languages'
import type { FreshAsrEngine } from './asr-hardware-preference'

export type AsrExperience = 'unmeasured' | 'live' | 'keeping-up' | 'falling-behind'

export interface AsrProbeSample {
  engine: FreshAsrEngine
  audioSeconds: number
  elapsedMs: number
  /** Share of reference words present in the hypothesis, from 0 to 1. */
  wordAccuracy?: number
}

export interface DeviceAsrCandidate {
  engine: FreshAsrEngine
  eligible: boolean
  realTimeFactor: number | null
  experience: AsrExperience
  wordAccuracy: number | null
  ineligibleReason: 'language' | null
}

export interface DeviceAsrVerification {
  recommended: FreshAsrEngine
  experience: AsrExperience
  reason: 'default' | 'language' | 'speed' | 'accuracy' | 'quality'
  cloudAlternative: 'deepgram-nova3' | null
  candidates: DeviceAsrCandidate[]
}

const EXPERIENCE_RANK: Record<AsrExperience, number> = {
  unmeasured: -1,
  'falling-behind': 0,
  'keeping-up': 1,
  live: 2
}

/** Seconds of audio per second of compute. Null when the sample cannot be timed. */
export function asrRealTimeFactor(audioSeconds: number, elapsedMs: number): number | null {
  if (!Number.isFinite(audioSeconds) || audioSeconds <= 0) return null
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0) return null
  return elapsedMs / 1000 / audioSeconds
}

/** A live window is 6s. Finishing in half of that is comfortable; finishing after the window is late. */
export function asrExperience(realTimeFactor: number | null): AsrExperience {
  if (realTimeFactor === null) return 'unmeasured'
  if (realTimeFactor <= 0.5) return 'live'
  if (realTimeFactor <= 1) return 'keeping-up'
  return 'falling-behind'
}

/** Fraction of reference words that appear in the hypothesis. Order is ignored; repeats count once each. */
export function asrWordAccuracy(hypothesis: string, reference: string): number {
  const expected = words(reference)
  if (expected.length === 0) return 0
  const heard = new Set(words(hypothesis))
  let hits = 0
  for (const word of expected) if (heard.has(word)) hits += 1
  return hits / expected.length
}

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9']+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 0)
}

function accuracyOf(value: number | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null
}

function pick(candidates: DeviceAsrCandidate[], compare: (left: DeviceAsrCandidate, right: DeviceAsrCandidate) => number): FreshAsrEngine {
  return [...candidates].sort(compare)[0].engine
}

/**
 * Choose the on-device engine for this machine. Language coverage wins over a measurement.
 * Among engines that keep up, the more accurate one wins, then the faster one, then Parakeet.
 * A measured engine that falls behind yields to one that keeps up. When every measured engine
 * is late, the least-late one stays, and Deepgram Nova-3 is the cloud slot if a broker exists.
 */
export function verifyDeviceAsrFit(input: {
  language: string
  probes?: readonly AsrProbeSample[]
  brokerAvailable?: boolean
}): DeviceAsrVerification {
  const covered = parakeetCoversLanguage(input.language)
  const probes = new Map<FreshAsrEngine, AsrProbeSample>()
  for (const probe of input.probes ?? []) {
    if (probe.engine === 'parakeet' || probe.engine === 'whisper') probes.set(probe.engine, probe)
  }
  const candidates: DeviceAsrCandidate[] = (['parakeet', 'whisper'] as const).map((engine) => {
    const probe = probes.get(engine)
    const realTimeFactor = probe ? asrRealTimeFactor(probe.audioSeconds, probe.elapsedMs) : null
    const ineligible = engine === 'parakeet' && !covered
    return {
      engine,
      eligible: !ineligible,
      realTimeFactor,
      experience: asrExperience(realTimeFactor),
      wordAccuracy: probe ? accuracyOf(probe.wordAccuracy) : null,
      ineligibleReason: ineligible ? 'language' : null
    }
  })
  const eligible = candidates.filter((candidate) => candidate.eligible)
  const measured = eligible.filter((candidate) => candidate.experience !== 'unmeasured')
  const keepingUp = measured.filter(
    (candidate) => candidate.experience === 'live' || candidate.experience === 'keeping-up'
  )

  let recommended: FreshAsrEngine
  let reason: DeviceAsrVerification['reason']
  if (!covered) {
    recommended = 'whisper'
    reason = 'language'
  } else if (keepingUp.length > 0) {
    recommended = pick(keepingUp, (left, right) => {
      const accuracy = (right.wordAccuracy ?? -1) - (left.wordAccuracy ?? -1)
      if (accuracy !== 0) return accuracy
      const experience = EXPERIENCE_RANK[right.experience] - EXPERIENCE_RANK[left.experience]
      if (experience !== 0) return experience
      const speed = (left.realTimeFactor ?? Number.POSITIVE_INFINITY) - (right.realTimeFactor ?? Number.POSITIVE_INFINITY)
      if (speed !== 0) return speed
      return left.engine === 'parakeet' ? -1 : 1
    })
    const winner = keepingUp.find((candidate) => candidate.engine === recommended)!
    const others = keepingUp.filter((candidate) => candidate.engine !== recommended)
    const moreAccurate = others.some(
      (candidate) => winner.wordAccuracy !== null && winner.wordAccuracy > (candidate.wordAccuracy ?? -1)
    )
    reason = moreAccurate ? 'accuracy' : keepingUp.length > 1 ? 'speed' : 'quality'
  } else if (measured.length > 0) {
    recommended = pick(measured, (left, right) => {
      return (left.realTimeFactor ?? Number.POSITIVE_INFINITY) - (right.realTimeFactor ?? Number.POSITIVE_INFINITY)
    })
    reason = 'quality'
  } else {
    recommended = 'parakeet'
    reason = 'default'
  }

  const chosen = candidates.find((candidate) => candidate.engine === recommended)!
  return {
    recommended,
    experience: chosen.experience,
    reason,
    cloudAlternative: chosen.experience === 'falling-behind' && input.brokerAvailable === true ? 'deepgram-nova3' : null,
    candidates
  }
}
