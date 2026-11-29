/**
 * M1-M8 stimulus, reference observations, and pass/fail evaluators.
 * Durations and counts match Hammer's stress pack. Dry-run observations are
 * synthetic and are labeled as such by the runner. They are not Mac measurements.
 */
import { createHash } from 'node:crypto'
import { GIBIBYTE, isMonotonicClimb, percentile } from './guards.mjs'

export const CASES = Object.freeze({
  M1: Object.freeze({
    id: 'M1',
    title: 'Long meeting (2 h+)',
    wallMs: (2 * 60 + 15) * 60 * 1000,
    rssCapBytes: 2 * GIBIBYTE,
    sampleMs: 5_000,
    warmupMs: 15 * 60 * 1000,
    rssGrowthMax: 0.15,
    handleGrowthMax: 0.05,
    heapGrowthMax: 0.2,
    unresponsiveMaxMs: 5_000
  }),
  M2: Object.freeze({
    id: 'M2',
    title: 'Coach toggle spam',
    wallMs: 20 * 60 * 1000,
    rssCapBytes: Math.round(1.5 * GIBIBYTE),
    lockToggles: 500,
    toggleHz: 5,
    hovers: 1000,
    hoverHz: 10,
    mixed: 200,
    cpuMaxPercent: 3,
    cpuSettleMs: 10_000
  }),
  M3: Object.freeze({
    id: 'M3',
    title: 'Speech start/stop + consent races',
    wallMs: 20 * 60 * 1000,
    rssCapBytes: Math.round(1.5 * GIBIBYTE),
    startStops: 300,
    consentRounds: 100,
    autoAckMs: 6_000,
    lateGrantMs: 10_000,
    threadSlack: 2
  }),
  M4: Object.freeze({
    id: 'M4',
    title: 'Large transcript (10k segments)',
    wallMs: 15 * 60 * 1000,
    rssCapBytes: 2 * GIBIBYTE,
    openMaxMs: 3_000,
    frameP95MaxMs: 33,
    searchP95MaxMs: 300,
    counts: Object.freeze([10_000, 25_000])
  }),
  M5: Object.freeze({
    id: 'M5',
    title: 'Quit during flush',
    wallMs: 15 * 60 * 1000,
    rssCapBytes: Math.round(1.5 * GIBIBYTE),
    rounds: 30,
    killRounds: 5,
    relaunchMaxMs: 5_000
  }),
  M6: Object.freeze({
    id: 'M6',
    title: 'LLM route failure injection',
    wallMs: 30 * 60 * 1000,
    rssCapBytes: Math.round(1.5 * GIBIBYTE),
    roundsPerMode: 20,
    cliModes: Object.freeze(['exit', 'hang', 'garbage', 'enoent']),
    apiModes: Object.freeze(['500', 'timeout', 'reset']),
    configuredTimeoutMs: 5_000,
    timeoutSlackMs: 2_000,
    retryLimit: 2
  }),
  M7: Object.freeze({
    id: 'M7',
    title: 'Concurrent top-bar + coach asks',
    wallMs: 20 * 60 * 1000,
    rssCapBytes: Math.round(1.5 * GIBIBYTE),
    pairedRounds: 200,
    pairGapMs: 50,
    parallelRounds: 50,
    parallelAsks: 5,
    latencyFactor: 2
  }),
  M8: Object.freeze({
    id: 'M8',
    title: 'Soak + energy',
    wallMs: (2 * 60 + 15) * 60 * 1000,
    during: 'M1',
    idleCpuMaxPercent: 2,
    idleEnergyMax: 5
  })
})

export const CASE_ORDER = Object.freeze(['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8'])

export function mulberry32(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let value = Math.imul(state ^ (state >>> 15), 1 | state)
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

export function hashSeed(text) {
  const digest = createHash('sha256').update(String(text)).digest()
  return digest.readUInt32BE(0)
}

export function syntheticSegments(count) {
  const lines = new Array(count)
  for (let index = 0; index < count; index += 1) {
    const speaker = index % 2 === 0 ? 'unknown' : 'you'
    lines[index] = { speaker, text: `synthetic segment ${index}`, t: index * 1000 }
  }
  return lines
}

export function hashSegments(lines) {
  const hash = createHash('sha256')
  for (const line of lines) hash.update(`${line.speaker}\t${line.t}\t${line.text}\n`)
  return hash.digest('hex')
}

export function silenceWav(seconds = 1, sampleRate = 16_000) {
  const samples = seconds * sampleRate
  const dataBytes = samples * 2
  const buffer = Buffer.alloc(44 + dataBytes)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + dataBytes, 4)
  buffer.write('WAVE', 8)
  buffer.write('fmt ', 12)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(dataBytes, 40)
  return buffer
}

function finish(reasons, metrics) {
  return {
    ok: reasons.length === 0,
    status: reasons.length === 0 ? 'pass' : 'fail',
    reasons,
    metrics
  }
}

export function isM1Idle(tMs, spec = CASES.M1) {
  if (tMs < spec.warmupMs) return false
  return (tMs - spec.warmupMs) % (10 * 60 * 1000) < 60 * 1000
}

export function synthesizeM1(seed = 1, overrides = {}) {
  const spec = { ...CASES.M1, ...overrides }
  const samples = []
  const handles = []
  let index = 0
  for (let tMs = 0; tMs <= spec.wallMs; tMs += spec.sampleMs) {
    const warmed = tMs >= spec.warmupMs
    const warmSpan = Math.max(spec.sampleMs, spec.wallMs - spec.warmupMs)
    const warmFraction = warmed ? (tMs - spec.warmupMs) / warmSpan : 0
    const rssBytes = Math.round(400 * 1024 * 1024 * (warmed ? 1.1 * (1 + 0.04 * warmFraction) : 1 + 0.1 * (tMs / spec.warmupMs)))
    const handle = 100 + (index % 5 === 0 ? 4 : index % 2 === 0 ? 1 : 3)
    const idle = isM1Idle(tMs, spec)
    samples.push({
      tMs,
      rssBytes,
      helperRssBytes: 8 * 1024 * 1024,
      cpuPercent: idle ? 1 : 6,
      energyImpact: idle ? 2 : 8,
      idle,
      gapMs: index === 0 ? 0 : spec.sampleMs,
      unresponsiveMs: 0
    })
    handles.push({ tMs, handles: handle })
    index += 1
  }
  const segments = Math.floor(spec.wallMs / spec.sampleMs)
  return {
    id: 'M1',
    seed,
    synthetic: true,
    samples,
    handles,
    heap: [
      { phase: 't0', usedBytes: 50_000_000 },
      { phase: 'warmup', usedBytes: 52_000_000 },
      { phase: 'end', usedBytes: 55_000_000 }
    ],
    leaks: { t0: 0, warmup: 0, end: 0 },
    segmentsFed: segments,
    coachConfirmed: true
  }
}

export function evaluateM1(observation, spec = CASES.M1) {
  const reasons = []
  const samples = observation.samples || []
  const handles = (observation.handles || []).map((row) => row.handles ?? row)
  if (samples.length === 0) reasons.push('no process samples')
  if (handles.length === 0 || handles.some((value) => !Number.isFinite(value))) reasons.push('handle count was not measured')
  const warmed = samples.filter((sample) => sample.tMs >= spec.warmupMs)
  const baselineRss = warmed[0]?.rssBytes
  const endRss = warmed[warmed.length - 1]?.rssBytes
  const rssGrowth = baselineRss > 0 ? (endRss - baselineRss) / baselineRss : Infinity
  const peakRssBytes = samples.reduce((peak, sample) => Math.max(peak, sample.rssBytes || 0), 0)
  const handleBaseline = handles[0] ?? 0
  const handleEnd = handles[handles.length - 1] ?? 0
  const handleDelta = handleEnd - handleBaseline
  const handleGrowth = handleBaseline > 0 ? handleDelta / handleBaseline : handleEnd === 0 ? 0 : Infinity
  const heapStart = observation.heap?.find((point) => point.phase === 'warmup')?.usedBytes
  const heapEnd = observation.heap?.find((point) => point.phase === 'end')?.usedBytes
  const heapGrowth = heapStart > 0 ? (heapEnd - heapStart) / heapStart : Infinity
  const leaksMeasured = Number.isFinite(observation.leaks?.t0) && Number.isFinite(observation.leaks?.end)
  const leakDelta = leaksMeasured ? observation.leaks.end - observation.leaks.t0 : null
  if (!leaksMeasured && observation.requireLeaks === true) reasons.push('leaks were not measured')
  if (!(baselineRss > 0) || rssGrowth >= spec.rssGrowthMax) {
    reasons.push(`RSS growth after warmup is ${rssGrowth}, cap is under ${spec.rssGrowthMax}`)
  }
  if (handleGrowth > spec.handleGrowthMax) {
    reasons.push(`handle growth ${handleGrowth} exceeds ${spec.handleGrowthMax}`)
  }
  if (isMonotonicClimb(handles)) reasons.push('handle count climbed monotonically')
  if (!(heapStart > 0) || heapGrowth > spec.heapGrowthMax) {
    reasons.push(`renderer heap growth after GC is ${heapGrowth}, cap is ${spec.heapGrowthMax}`)
  }
  if (leakDelta > 0) reasons.push(`new leaks: ${leakDelta}`)
  if (samples.some((sample) => stallExceeded(sample, spec))) {
    reasons.push('main process unresponsive for more than 5 s')
  }
  if (peakRssBytes > spec.rssCapBytes) reasons.push('RSS exceeded the 2 GiB cap')
  if (observation.coachConfirmed !== true) reasons.push('coach was not confirmed active')
  return finish(reasons, {
    peakRssBytes,
    rssGrowth,
    handleDelta,
    leaks: leakDelta,
    p95Ms: null,
    idleCpuPercent: null
  })
}

export function stallExceeded(sample, spec = CASES.M1) {
  if ((sample.unresponsiveMs || 0) > spec.unresponsiveMaxMs) return true
  const extraGap = (sample.gapMs || 0) - (sample.plannedSleepMs || 0)
  return extraGap > spec.unresponsiveMaxMs
}

export function coachEvents(spec = CASES.M2) {
  const events = []
  for (let index = 0; index < spec.lockToggles; index += 1) {
    events.push({ type: index % 2 === 0 ? 'lock' : 'unlock', hz: spec.toggleHz })
  }
  for (let index = 0; index < spec.hovers; index += 1) {
    events.push({ type: index % 2 === 0 ? 'enter' : 'leave', hz: spec.hoverHz })
  }
  for (let index = 0; index < spec.mixed; index += 1) {
    events.push({ type: index % 2 === 0 ? 'hide' : 'unlock', hz: spec.toggleHz })
  }
  return events
}

export function applyCoachEvents(events) {
  const state = { locked: false, hidden: false, windows: 1, clickThrough: 0 }
  for (const event of events) {
    if (event.type === 'lock') state.locked = true
    if (event.type === 'unlock') state.locked = false
    if (event.type === 'hide') state.hidden = true
    if (event.type === 'enter') state.hidden = false
    if (event.type === 'leave') state.hidden = true
  }
  return { ...state, lastInput: events[events.length - 1]?.type ?? null }
}

export function synthesizeM2(seed = 1) {
  const events = coachEvents()
  const state = applyCoachEvents(events)
  return {
    id: 'M2',
    seed,
    synthetic: true,
    events: events.length,
    lastInput: state.lastInput,
    observed: state,
    coachWindows: 1,
    clickThrough: 0,
    cpuPercent: 1,
    settleMs: CASES.M2.cpuSettleMs,
    peakRssBytes: 600 * 1024 * 1024
  }
}

export function evaluateM2(observation, spec = CASES.M2) {
  const reasons = []
  const expected = applyCoachEvents(coachEvents(spec))
  const observed = observation.observed || {}
  if (observation.lastInput !== expected.lastInput || observed.locked !== expected.locked || observed.hidden !== expected.hidden) {
    reasons.push('final coach state does not match the last input')
  }
  if (observation.coachWindows !== 1) reasons.push('coach window count is not 1')
  if ((observation.clickThrough || 0) !== 0) reasons.push('a click-through window was left over')
  if (!(observation.cpuPercent < spec.cpuMaxPercent) || observation.settleMs > spec.cpuSettleMs) {
    reasons.push('CPU did not return under 3% within 10 s')
  }
  if (observation.peakRssBytes > spec.rssCapBytes) reasons.push('RSS exceeded the 1.5 GiB cap')
  return finish(reasons, {
    peakRssBytes: observation.peakRssBytes,
    rssGrowth: null,
    handleDelta: null,
    leaks: null,
    p95Ms: null,
    idleCpuPercent: observation.cpuPercent
  })
}

export function consentPlan(seed, spec = CASES.M3) {
  const random = mulberry32(hashSeed(`M3:${seed}`))
  const decisions = ['accept', 'deny', 'dismiss']
  const rounds = []
  for (let index = 0; index < spec.consentRounds; index += 1) {
    const late = index === spec.consentRounds - 1
    rounds.push({
      round: index + 1,
      decision: decisions[index % decisions.length],
      delayMs: late ? spec.lateGrantMs : Math.floor(random() * 501),
      autoAckMs: spec.autoAckMs
    })
  }
  return rounds
}

export function simulateConsent(rounds, spec = CASES.M3, options = {}) {
  const ackStartsCapture = options.ackStartsCapture === true
  let capture = false
  let maxConcurrent = 0
  let captureBeforeConsent = false
  let autoAckHeld = true
  const logs = []
  let startStops = 0
  let accepted = false
  for (const round of rounds) {
    const grantLate = round.delayMs >= spec.autoAckMs
    if (ackStartsCapture && grantLate && round.decision === 'accept') {
      capture = true
      captureBeforeConsent = true
      autoAckHeld = false
      maxConcurrent = Math.max(maxConcurrent, 1)
    }
    logs.push(round.decision)
    if (round.decision !== 'accept') continue
    if (capture) maxConcurrent = Math.max(maxConcurrent, 2)
    accepted = true
    capture = true
    maxConcurrent = Math.max(maxConcurrent, capture ? 1 : 0)
    capture = false
  }
  if (accepted && !captureBeforeConsent) {
    capture = false
    for (let index = 0; index < spec.startStops; index += 1) {
      const starting = index % 2 === 0
      if (starting && capture) maxConcurrent = Math.max(maxConcurrent, 2)
      capture = starting
      startStops += 1
    }
    capture = false
  }
  return {
    captureBeforeConsent,
    maxConcurrent,
    consentLogs: logs.length,
    consentRounds: rounds.length,
    autoAckHeld,
    threadDelta: 0,
    audioEngineDelta: 0,
    stuckListening: false,
    startStops
  }
}

export function synthesizeM3(seed = 1) {
  const rounds = consentPlan(seed)
  return { id: 'M3', seed, synthetic: true, rounds: rounds.length, ...simulateConsent(rounds), peakRssBytes: 500 * 1024 * 1024 }
}

export function evaluateM3(observation, spec = CASES.M3) {
  const reasons = []
  if (observation.captureBeforeConsent) reasons.push('capture started before consent')
  if ((observation.maxConcurrent || 0) > 1) reasons.push('more than one capture session')
  if (Math.abs(observation.threadDelta || 0) > spec.threadSlack) reasons.push('thread count did not return to baseline')
  if (Math.abs(observation.audioEngineDelta || 0) > spec.threadSlack) reasons.push('audio-engine count did not return to baseline')
  if (observation.stuckListening) reasons.push('stuck listening state')
  if (observation.consentLogs !== observation.consentRounds) reasons.push('consent outcome was not logged once per round')
  if (!observation.autoAckHeld) reasons.push('the 6 s auto-ack started capture before the 10 s grant')
  if (observation.startStops !== spec.startStops) reasons.push('start/stop count is not 300')
  if (observation.peakRssBytes > spec.rssCapBytes) reasons.push('RSS exceeded the 1.5 GiB cap')
  return finish(reasons, {
    peakRssBytes: observation.peakRssBytes ?? null,
    rssGrowth: null,
    handleDelta: null,
    leaks: null,
    p95Ms: null,
    idleCpuPercent: null
  })
}

export function synthesizeM4(seed = 1) {
  const ten = syntheticSegments(10_000)
  const twentyFive = syntheticSegments(25_000)
  const frames = Array.from({ length: 120 }, () => 16)
  const searches = Array.from({ length: 20 }, () => 40)
  return {
    id: 'M4',
    seed,
    synthetic: true,
    openMs10k: 200,
    frameP95Ms: percentile(frames, 95),
    searchP95Ms: percentile(searches, 95),
    exportCount10k: ten.length,
    exportCount25k: twentyFive.length,
    segmentHash10k: hashSegments(ten),
    segmentHash25k: hashSegments(twentyFive),
    peakRssBytes: 700 * 1024 * 1024
  }
}

export function evaluateM4(observation, spec = CASES.M4) {
  const reasons = []
  if (!(observation.openMs10k < spec.openMaxMs)) reasons.push('10k transcript did not open in under 3 s')
  if (!(observation.frameP95Ms < spec.frameP95MaxMs)) reasons.push('scroll frame p95 is not under 33 ms')
  if (!(observation.searchP95Ms < spec.searchP95MaxMs)) reasons.push('search p95 is not under 300 ms')
  if (observation.exportCount10k !== 10_000 || observation.exportCount25k !== 25_000) {
    reasons.push('export segment count does not match the fixture')
  }
  if (observation.peakRssBytes > spec.rssCapBytes) reasons.push('RSS exceeded the 2 GiB cap')
  return finish(reasons, {
    peakRssBytes: observation.peakRssBytes,
    rssGrowth: null,
    handleDelta: null,
    leaks: null,
    p95Ms: observation.frameP95Ms,
    idleCpuPercent: null
  })
}

export function quitPlan(seed, spec = CASES.M5) {
  const random = mulberry32(hashSeed(`M5:${seed}`))
  const killIndexes = new Set([0, 6, 12, 18, 24])
  const rounds = []
  for (let index = 0; index < spec.rounds; index += 1) {
    const acked = [1, 2, 3]
    const inflight = 4
    const kill = killIndexes.has(index)
    const point = Math.floor(random() * (acked.length + 1))
    const kept = acked.slice(0, point === 0 ? acked.length : point)
    rounds.push({
      round: index + 1,
      kind: kill ? 'kill' : 'term',
      seedPoint: point,
      acked: kept,
      inflight: kill ? inflight : null,
      after: kept,
      corrupt: false,
      duplicate: false,
      relaunchMs: 400,
      crashDialogs: 0
    })
  }
  if ([...killIndexes].filter((index) => index < spec.rounds).length !== spec.killRounds) {
    throw new Error('M5 kill-round schedule drifted from the spec')
  }
  return rounds
}

function sameList(left = [], right = []) {
  if (left.length !== right.length) return false
  return left.every((value, index) => value === right[index])
}

export function synthesizeM5(seed = 1) {
  return { id: 'M5', seed, synthetic: true, rounds: quitPlan(seed), peakRssBytes: 450 * 1024 * 1024 }
}

export function evaluateM5(observation, spec = CASES.M5) {
  const reasons = []
  const rounds = observation.rounds || []
  if (rounds.length !== spec.rounds) reasons.push(`expected ${spec.rounds} rounds`)
  if (rounds.filter((round) => round.kind === 'kill').length !== spec.killRounds) reasons.push('expected five KILL rounds')
  for (const round of rounds) {
    if (round.corrupt) reasons.push({ round: round.round, message: 'corruption' })
    if (round.duplicate || new Set(round.after).size !== (round.after || []).length) {
      reasons.push({ round: round.round, message: 'duplicate segment' })
    }
    if (!(round.relaunchMs < spec.relaunchMaxMs)) reasons.push({ round: round.round, message: 'relaunch slower than 5 s' })
    if ((round.crashDialogs || 0) > 0) reasons.push({ round: round.round, message: 'crash dialog' })
    if (round.kind === 'term' && !sameList(round.after, round.acked)) {
      reasons.push({ round: round.round, message: 'TERM lost an acked segment' })
    }
    if (round.kind === 'kill') {
      const absent = sameList(round.after, round.acked)
      const complete = round.inflight != null && sameList(round.after, [...round.acked, round.inflight])
      if (!absent && !complete) reasons.push({ round: round.round, message: 'KILL left a partial or corrupt segment' })
    }
  }
  const firstBad = reasons.find((reason) => typeof reason === 'object' && reason.round)
  return {
    ...finish(
      reasons.map((reason) => (typeof reason === 'string' ? reason : `round ${reason.round}: ${reason.message}`)),
      {
        peakRssBytes: observation.peakRssBytes ?? null,
        rssGrowth: null,
        handleDelta: null,
        leaks: null,
        p95Ms: rounds.reduce((max, round) => Math.max(max, round.relaunchMs || 0), 0),
        idleCpuPercent: null
      }
    ),
    repro: firstBad ? { case: 'M5', seed: observation.seed ?? null, round: firstBad.round, timestamp: null } : null
  }
}

export function failureRounds(seed, spec = CASES.M6) {
  const rounds = []
  let round = 1
  for (const mode of spec.cliModes) {
    for (let index = 0; index < spec.roundsPerMode; index += 1) {
      const hang = mode === 'hang'
      rounds.push({
        round,
        mode: `cli-${mode}`,
        hang,
        bothFailed: false,
        fallbackMs: hang ? spec.configuredTimeoutMs : 100,
        timeoutMs: spec.configuredTimeoutMs,
        errorShown: false,
        retries: 1,
        retryLimit: spec.retryLimit,
        recovered: true
      })
      round += 1
    }
  }
  for (const mode of spec.apiModes) {
    for (let index = 0; index < spec.roundsPerMode; index += 1) {
      const hang = mode === 'timeout'
      rounds.push({
        round,
        mode: `api-${mode}`,
        hang,
        bothFailed: true,
        fallbackMs: hang ? spec.configuredTimeoutMs : 100,
        timeoutMs: spec.configuredTimeoutMs,
        errorShown: true,
        retries: spec.retryLimit,
        retryLimit: spec.retryLimit,
        recovered: true
      })
      round += 1
    }
  }
  return { seed, rounds }
}

export function synthesizeM6(seed = 1) {
  const plan = failureRounds(seed)
  return {
    id: 'M6',
    seed,
    synthetic: true,
    rounds: plan.rounds,
    zombieChildren: 0,
    baselineChildren: 0,
    peakRssBytes: 400 * 1024 * 1024
  }
}

export function evaluateM6(observation, spec = CASES.M6) {
  const reasons = []
  for (const round of observation.rounds || []) {
    const late = round.fallbackMs > round.timeoutMs + spec.timeoutSlackMs
    const earlyHang = round.hang && round.fallbackMs < round.timeoutMs - spec.timeoutSlackMs
    if (late || earlyHang) {
      reasons.push({ round: round.round, message: 'fallback outside the configured timeout ±2 s' })
    }
    if (round.bothFailed && !round.errorShown) reasons.push({ round: round.round, message: 'both routes failed without a visible error' })
    if (round.retries > round.retryLimit) reasons.push({ round: round.round, message: 'retry storm' })
    if (!round.recovered) reasons.push({ round: round.round, message: 'next ask did not succeed after the stub recovered' })
  }
  if ((observation.zombieChildren || 0) > (observation.baselineChildren || 0)) {
    reasons.push('zombie CLI child processes remained')
  }
  const firstBad = reasons.find((reason) => reason && reason.round)
  return {
    ...finish(
      reasons.map((reason) => (typeof reason === 'string' ? reason : `round ${reason.round}: ${reason.message}`)),
      {
        peakRssBytes: observation.peakRssBytes ?? null,
        rssGrowth: null,
        handleDelta: null,
        leaks: null,
        p95Ms: percentile((observation.rounds || []).map((round) => round.fallbackMs), 95),
        idleCpuPercent: null
      }
    ),
    repro: firstBad ? { case: 'M6', seed: observation.seed ?? null, round: firstBad.round, timestamp: null } : null
  }
}

export function askPlan(spec = CASES.M7) {
  const asks = []
  for (let round = 1; round <= spec.pairedRounds; round += 1) {
    asks.push({ id: `top-${round}`, surface: 'top-bar', round, gapMs: spec.pairGapMs })
    asks.push({ id: `coach-${round}`, surface: 'coach', round, gapMs: spec.pairGapMs })
  }
  for (let round = 1; round <= spec.parallelRounds; round += 1) {
    for (let slot = 1; slot <= spec.parallelAsks; slot += 1) {
      asks.push({ id: `parallel-${round}-${slot}`, surface: slot % 2 === 0 ? 'coach' : 'top-bar', round: 1000 + round, gapMs: 0 })
    }
  }
  return asks
}

export function synthesizeM7(seed = 1) {
  const asks = askPlan()
  return {
    id: 'M7',
    seed,
    synthetic: true,
    asks: asks.length,
    answers: asks.map((ask) => ({ id: ask.id, surface: ask.surface, expectedSurface: ask.surface })),
    deadlock: false,
    baselineMs: 100,
    p95Ms: 150,
    lockHeld: false,
    peakRssBytes: 420 * 1024 * 1024
  }
}

export function evaluateM7(observation, spec = CASES.M7) {
  const reasons = []
  const expected = askPlan(spec)
  const answers = observation.answers || []
  const seen = new Map()
  for (const answer of answers) {
    if (seen.has(answer.id)) reasons.push(`duplicate answer for ${answer.id}`)
    seen.set(answer.id, answer)
    if (answer.surface !== answer.expectedSurface) reasons.push(`cross-talk on ${answer.id}`)
  }
  for (const ask of expected) {
    if (!seen.has(ask.id)) reasons.push(`missing answer for ${ask.id}`)
  }
  if (observation.deadlock) reasons.push('deadlock')
  if (!(observation.p95Ms < spec.latencyFactor * observation.baselineMs)) {
    reasons.push('p95 latency is not under 2x the single-ask baseline')
  }
  if (observation.lockHeld) reasons.push('provider lock held with no owner')
  if (observation.peakRssBytes > spec.rssCapBytes) reasons.push('RSS exceeded the 1.5 GiB cap')
  return finish(reasons, {
    peakRssBytes: observation.peakRssBytes,
    rssGrowth: null,
    handleDelta: null,
    leaks: null,
    p95Ms: observation.p95Ms,
    idleCpuPercent: null
  })
}

export function synthesizeM8(m1 = synthesizeM1()) {
  const idle = (m1.samples || []).filter((sample) => sample.idle)
  const cpu = idle.reduce((sum, sample) => sum + sample.cpuPercent, 0) / (idle.length || 1)
  const energy = idle.reduce((sum, sample) => sum + sample.energyImpact, 0) / (idle.length || 1)
  return {
    id: 'M8',
    seed: m1.seed,
    synthetic: true,
    during: 'M1',
    energyMeasured: true,
    idleSamples: idle.length,
    idleCpuPercent: cpu,
    idleEnergyImpact: energy,
    peakRssBytes: (m1.samples || []).reduce((peak, sample) => Math.max(peak, sample.rssBytes || 0), 0)
  }
}

export function evaluateM8(observation, spec = CASES.M8) {
  const reasons = []
  if (observation.energyMeasured !== true) reasons.push('energy impact was not measured')
  if (!(observation.idleSamples > 0)) reasons.push('no idle samples were recorded during M1')
  if (!(observation.idleCpuPercent < spec.idleCpuMaxPercent)) reasons.push('idle CPU average is not under 2%')
  if (!(observation.idleEnergyImpact < spec.idleEnergyMax)) reasons.push('idle energy impact average is not under 5')
  return finish(reasons, {
    peakRssBytes: observation.peakRssBytes ?? null,
    rssGrowth: null,
    handleDelta: null,
    leaks: null,
    p95Ms: null,
    idleCpuPercent: observation.idleCpuPercent
  })
}

const EVALUATORS = {
  M1: evaluateM1,
  M2: evaluateM2,
  M3: evaluateM3,
  M4: evaluateM4,
  M5: evaluateM5,
  M6: evaluateM6,
  M7: evaluateM7,
  M8: evaluateM8
}

const SYNTHESIZERS = {
  M1: synthesizeM1,
  M2: synthesizeM2,
  M3: synthesizeM3,
  M4: synthesizeM4,
  M5: synthesizeM5,
  M6: synthesizeM6,
  M7: synthesizeM7
}

export function synthesizeCase(id, seed, shared = {}) {
  if (id === 'M8') return synthesizeM8(shared.M1 || synthesizeM1(seed))
  const build = SYNTHESIZERS[id]
  if (!build) throw new Error(`unknown stress case ${id}`)
  return build(seed)
}

export function evaluateCase(id, observation) {
  const evaluate = EVALUATORS[id]
  if (!evaluate) throw new Error(`unknown stress case ${id}`)
  const result = evaluate(observation)
  return { repro: null, ...result }
}
