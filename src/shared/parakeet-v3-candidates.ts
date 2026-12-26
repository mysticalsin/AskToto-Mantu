/** Measured Parakeet v3 decode policy. A candidate ships only through `shipCandidate`. */

export const DICTATION_BUDGET_MS = 700

/** The decode that ships. Nothing else is on until a fixture measurement passes the gate. */
export const PARAKEET_V3_DEFAULTS = {
  provider: 'cpu',
  decodingMethod: 'greedy_search',
  hotwords: false,
  modelFile: 'int8'
} as const

export type CandidateId = 'coreml' | 'fp16' | 'threads' | 'chunk' | 'hotwords' | 'beam'

export interface CandidateMeasurement {
  id: CandidateId
  available: boolean
  unavailableReason?: string
  /** Negative means fewer errors than the current decode. */
  werDelta: number | null
  /** Negative means lower latency than the current decode. */
  latencyMsDelta: number | null
  dictationP95Ms: number | null
  accuracyDroppedOnAnyFixture: boolean
  /**
   * Every fixture's text matches the current decode byte for byte.
   * Required before a faster candidate that did not lower the word error can ship.
   */
  byteIdentical?: boolean
}

export interface CandidateScore {
  werDelta: number
  latencyMsDelta: number
  dictationP95Ms: number | null
  /** One fixture got worse even when the average did not. */
  fixtureDropped?: boolean
  /** Every fixture's text matches the current decode byte for byte. */
  byteIdentical?: boolean
}

export interface ParakeetProbe {
  coremlProviderToken: boolean
  fp16ResidentBytes: number | null
  ramBudgetBytes: number
  modelScored: boolean
  scored?: Partial<Record<CandidateId, CandidateScore>>
}

const CANDIDATE_ORDER: readonly CandidateId[] = ['coreml', 'fp16', 'threads', 'chunk', 'hotwords', 'beam']

function fp16Fits(probe: ParakeetProbe): boolean {
  const bytes = probe.fp16ResidentBytes
  return typeof bytes === 'number' && Number.isFinite(bytes) && bytes > 0 && bytes <= probe.ramBudgetBytes
}

function finite(value: number | null): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function shipCandidate(measurement: CandidateMeasurement): { ship: boolean; reason: string } {
  if (!measurement.available) return { ship: false, reason: measurement.unavailableReason ?? 'not available' }
  if (!finite(measurement.werDelta) || !finite(measurement.latencyMsDelta)) {
    return { ship: false, reason: 'not measured' }
  }
  if (measurement.accuracyDroppedOnAnyFixture || measurement.werDelta > 0) {
    return { ship: false, reason: 'accuracy dropped' }
  }
  const faster = measurement.latencyMsDelta < 0
  const moreAccurate = measurement.werDelta < 0
  if (!faster && !moreAccurate) return { ship: false, reason: 'no improvement' }
  if (faster && !moreAccurate && measurement.byteIdentical !== true) {
    return { ship: false, reason: 'text changed' }
  }
  if (moreAccurate && (!finite(measurement.dictationP95Ms) || measurement.dictationP95Ms > DICTATION_BUDGET_MS)) {
    return { ship: false, reason: 'dictation budget exceeded' }
  }
  if (faster && moreAccurate) return { ship: true, reason: 'faster and more accurate' }
  if (moreAccurate) return { ship: true, reason: 'more accurate inside the dictation budget' }
  return { ship: true, reason: 'faster with accuracy held' }
}

function held(id: CandidateId, reason: string): CandidateMeasurement {
  return {
    id,
    available: false,
    unavailableReason: reason,
    werDelta: null,
    latencyMsDelta: null,
    dictationP95Ms: null,
    accuracyDroppedOnAnyFixture: false
  }
}

function unscored(id: CandidateId): CandidateMeasurement {
  return {
    id,
    available: true,
    unavailableReason: 'not measured on fixtures',
    werDelta: null,
    latencyMsDelta: null,
    dictationP95Ms: null,
    accuracyDroppedOnAnyFixture: false
  }
}

function fromScore(id: CandidateId, score: CandidateScore): CandidateMeasurement {
  return {
    id,
    available: true,
    werDelta: score.werDelta,
    latencyMsDelta: score.latencyMsDelta,
    dictationP95Ms: score.dictationP95Ms,
    accuracyDroppedOnAnyFixture: score.werDelta > 0 || score.fixtureDropped === true,
    byteIdentical: score.byteIdentical === true
  }
}

/** Turns a machine probe into one row per candidate. Unscored rows cannot ship. */
export function probedParakeetCandidates(probe: ParakeetProbe): CandidateMeasurement[] {
  return CANDIDATE_ORDER.map((id) => {
    if (id === 'coreml' && probe.coremlProviderToken !== true) {
      return held(id, 'The pinned runtime has no Core ML provider token and falls back to cpu.')
    }
    if (id === 'fp16' && !fp16Fits(probe)) {
      return held(id, 'fp16 weights are absent from the manifest or would exceed the 900 MB listening RAM cap.')
    }
    const score = probe.modelScored ? probe.scored?.[id] : undefined
    if (!score) return unscored(id)
    return fromScore(id, score)
  })
}
