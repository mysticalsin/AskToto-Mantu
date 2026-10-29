// T-12: load harness. N concurrent fake meetings on one shared virtual clock. MEASURED, not a pass/fail gate beyond
// "all N finish with correct notes". Writes a receipt JSON to $CAP41_EVIDENCE_DIR when set.
import { mkdirSync, writeFileSync } from 'node:fs'
import { cpus, totalmem } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { VirtualClock } from '../fake/virtual-clock'
import { summarize } from './pipeline-kit'
import { GUEST, HOST, buildWorld } from './scenario-kit'
import type { World } from './scenario-kit'

const N = 50
const MEETING_MS = 180_000

function script(w: World, i: number): void {
  const p = w.provider
  p.participantJoins(0, HOST)
  p.participantJoins(0, GUEST)
  const off = (i % 5) * 500 // spread meetings so they do not all tick on the same instant
  p.speak(HOST.id, 10_000 + off, 40_000 + off, 300)
  p.speak(GUEST.id, 41_000 + off, 71_000 + off, 500)
  p.speak(HOST.id, 72_000 + off, 102_000 + off, 300)
  p.endMeeting(MEETING_MS)
}

const digest = (w: World): string =>
  JSON.stringify(w.lease.chunksFor(w.config.meetingKey).map((c) => [c.seq, c.speaker, c.text]))

describe('T-12 load: concurrent fake meetings', () => {
  it(`runs ${N} meetings to completion with correct notes and reports wall time and CPU per bot`, async () => {
    // reference run, alone
    const ref = buildWorld({ perSpeakerStreams: false })
    script(ref, 0)
    await ref.clock.advance(MEETING_MS + 10_000)
    await ref.outcome
    const refDigest = digest(ref)
    const refNotes = await summarize(ref)

    const clock = new VirtualClock(0)
    const worlds: World[] = []
    for (let i = 0; i < N; i++) {
      const w = buildWorld({
        clock,
        perSpeakerStreams: i % 2 === 1,
        lobby: { mode: 'admit', delayMs: 500 + (i % 10) * 500 },
        config: { meetingKey: `m1:load-${i}`, claimId: `claim-${i}` }
      })
      script(w, i)
      worlds.push(w)
    }

    const cpu0 = process.cpuUsage()
    const t0 = performance.now()
    await clock.advance(MEETING_MS + 10_000)
    const outcomes = await Promise.all(worlds.map((w) => w.outcome))
    const wallMs = performance.now() - t0
    const cpu = process.cpuUsage(cpu0)

    expect(outcomes.every((o) => o.state === 'done')).toBe(true)
    for (const w of worlds) {
      // same words, speakers and order as the single-meeting reference (mixed and per-speaker alike)
      expect(digest(w)).toBe(refDigest)
      const s = w.lease.session(w.config.meetingKey)
      expect(s.state).toBe('ended')
      expect(w.provider.sentChat).toHaveLength(1)
    }
    const sample = await summarize(worlds[N - 1])
    expect(sample.notes).toEqual(refNotes.notes)

    const joinLatencies = worlds.map((w) => w.bot.snapshot.announcedAtMs ?? Number.NaN).sort((a, b) => a - b)
    const p95 = joinLatencies[Math.ceil(0.95 * N) - 1]
    const cpuMs = (cpu.user + cpu.system) / 1000
    const receipt = {
      ticket: 'CAP41-B',
      scenario: 'T-12',
      evidenceLevel: 'MEASURED',
      concurrentMeetings: N,
      virtualMeetingMs: MEETING_MS,
      wallMs: Math.round(wallMs),
      cpuMsTotal: Math.round(cpuMs),
      cpuMsPerBot: Math.round((cpuMs / N) * 100) / 100,
      virtualJoinToAnnounceP95Ms: p95,
      framesAcceptedPerBot: Math.round(outcomes.reduce((a, o) => a + o.stats.acceptedFrames, 0) / N),
      chunksPerBot: Math.round(outcomes.reduce((a, o) => a + o.stats.chunksWritten, 0) / N),
      heapUsedMb: Math.round(process.memoryUsage().heapUsed / 1048576),
      machine: {
        cpu: cpus()[0]?.model,
        logicalCores: cpus().length,
        totalMemGb: Math.round(totalmem() / 2 ** 30),
        platform: process.platform,
        arch: process.arch,
        node: process.version
      },
      note: 'Fake provider, virtual clock, deterministic transcriber: measures bot-core overhead only (chunking, diarization, scheduling). Real browser/audio decode and speech-relay latency are NOT included.'
    }
    const dir = process.env.CAP41_EVIDENCE_DIR
    if (dir) {
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'T-12-load-receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`)
    }
    console.log(`T-12 receipt ${JSON.stringify(receipt)}`)
    expect(Number.isFinite(p95)).toBe(true)
  })
})
