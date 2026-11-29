import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CASES,
  askPlan,
  coachEvents,
  consentPlan,
  evaluateCase,
  evaluateM1,
  evaluateM2,
  evaluateM3,
  evaluateM4,
  evaluateM5,
  evaluateM6,
  evaluateM7,
  evaluateM8,
  failureRounds,
  quitPlan,
  simulateConsent,
  synthesizeCase
} from './evaluate.mjs'

test('case caps and counts match the stress pack', () => {
  assert.equal(CASES.M1.wallMs, (2 * 60 + 15) * 60 * 1000)
  assert.equal(CASES.M1.rssCapBytes, 2 * 1024 ** 3)
  assert.equal(CASES.M2.lockToggles, 500)
  assert.equal(CASES.M2.hovers, 1000)
  assert.equal(CASES.M2.mixed, 200)
  assert.equal(CASES.M2.toggleHz, 5)
  assert.equal(CASES.M2.hoverHz, 10)
  assert.equal(coachEvents().length, 1700)
  assert.equal(CASES.M3.startStops, 300)
  assert.equal(CASES.M3.consentRounds, 100)
  assert.equal(CASES.M3.autoAckMs, 6000)
  assert.equal(CASES.M3.lateGrantMs, 10000)
  const rounds = consentPlan('seed')
  assert.equal(rounds.length, 100)
  assert.equal(rounds[rounds.length - 1].delayMs, 10000)
  assert.equal(CASES.M4.counts[0], 10000)
  assert.equal(CASES.M4.counts[1], 25000)
  assert.equal(quitPlan('seed').length, 30)
  assert.equal(quitPlan('seed').filter((round) => round.kind === 'kill').length, 5)
  assert.equal(failureRounds('seed').rounds.length, 140)
  assert.equal(askPlan().length, 200 * 2 + 50 * 5)
  assert.equal(CASES.M8.during, 'M1')
})

test('synthetic observations pass and breached thresholds fail', () => {
  for (const id of ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8']) {
    const shared = { M1: synthesizeCase('M1', 'seed') }
    const observation = synthesizeCase(id, 'seed', shared)
    const result = evaluateCase(id, observation)
    assert.equal(result.status, 'pass', `${id} ${result.reasons?.join('; ')}`)
  }

  const grown = synthesizeCase('M1', 'seed')
  const warmed = grown.samples.filter((sample) => sample.tMs >= CASES.M1.warmupMs)
  grown.samples[grown.samples.length - 1] = {
    ...grown.samples[grown.samples.length - 1],
    rssBytes: Math.round(warmed[0].rssBytes * 1.2)
  }
  assert.equal(evaluateM1(grown).ok, false)

  const climb = synthesizeCase('M1', 'seed')
  climb.handles = climb.handles.map((row, index) => ({ ...row, handles: 100 + index }))
  assert.match(evaluateM1(climb).reasons.join('\n'), /monotonic/)

  const heap = synthesizeCase('M1', 'seed')
  heap.heap = [
    { phase: 't0', usedBytes: 10 },
    { phase: 'warmup', usedBytes: 100 },
    { phase: 'end', usedBytes: 130 }
  ]
  assert.match(evaluateM1(heap).reasons.join('\n'), /heap/)

  const leaks = synthesizeCase('M1', 'seed')
  leaks.leaks = { t0: 1, warmup: 1, end: 4 }
  assert.match(evaluateM1(leaks).reasons.join('\n'), /leaks/)

  const coach = synthesizeCase('M2', 'seed')
  coach.observed = { ...coach.observed, hidden: !coach.observed.hidden }
  assert.equal(evaluateM2(coach).ok, false)

  const early = synthesizeCase('M3', 'seed')
  early.captureBeforeConsent = true
  assert.match(evaluateM3(early).reasons.join('\n'), /before consent/)
  const acked = simulateConsent(consentPlan('seed'), CASES.M3, { ackStartsCapture: true })
  assert.equal(evaluateM3({ ...acked, peakRssBytes: 1 }).ok, false)

  const exact = synthesizeCase('M5', 'seed')
  exact.rounds[0].relaunchMs = 5000
  assert.equal(evaluateM5(exact).ok, false)

  const slow = synthesizeCase('M4', 'seed')
  slow.openMs10k = 3000
  slow.frameP95Ms = 33
  slow.searchP95Ms = 300
  slow.exportCount10k = 9999
  assert.equal(evaluateM4(slow).ok, false)

  const dup = synthesizeCase('M5', 'seed')
  dup.rounds[1].after = [...dup.rounds[1].after, dup.rounds[1].after[0]]
  dup.rounds[1].duplicate = true
  assert.equal(evaluateM5(dup).status, 'fail')
  assert.equal(evaluateM5(dup).repro.round, 2)

  const storm = synthesizeCase('M6', 'seed')
  storm.rounds[0].retries = 9
  storm.rounds[0].retryLimit = 2
  assert.match(evaluateM6(storm).reasons.join('\n'), /retry storm/)

  const crosstalk = synthesizeCase('M7', 'seed')
  crosstalk.answers[0].surface = 'coach'
  assert.match(evaluateM7(crosstalk).reasons.join('\n'), /cross-talk/)

  const busy = synthesizeCase('M8', 'seed', { M1: synthesizeCase('M1', 'seed') })
  busy.idleCpuPercent = 2
  busy.energyMeasured = true
  assert.equal(evaluateM8(busy).ok, false)
  busy.energyMeasured = false
  assert.match(evaluateM8(busy).reasons.join('\n'), /not measured/)
})
