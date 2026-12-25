// Throwaway branch. Runs the listening part of the weak-PC proof again and again, with a clock outside the app and a
// record of what every process did, and keeps the seconds around each standstill of 300 ms or more.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import { measureWeakPc } from './measure-weak-pc.mjs'

const [exe] = process.argv.slice(2)
const value = (name, other) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : other)
const out = resolve(value('--out', 'hunt'))
const until = Date.now() + Number(value('--minutes', '40')) * 60_000
mkdirSync(out, { recursive: true })
const witness = new Worker(new URL('./hunt-witness.mjs', import.meta.url), { argv: [out] })
witness.on('error', (error) => console.log(`witness: ${error.message}`))
const ask = (from, to) =>
  new Promise((done) => {
    const timer = setTimeout(() => done({ gaps: [], lines: ['no answer'] }), 10_000)
    witness.once('message', (answer) => (clearTimeout(timer), done(answer)))
    witness.postMessage({ from, to })
  })
const inside = (from, to) => (line) => {
  const [, date, time] = /(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d\.\d{3})/.exec(line) ?? []
  const at = date ? Date.parse(`${date}T${time}Z`) : NaN
  return at >= from && at <= to
}
await new Promise((done) => setTimeout(done, 6000))
// The packaged app of the repair. Two cases let the engine tidy its memory all the time, without and with the repair.
const CASES = [
  { name: 'tidies all the time, old flags', old: true, busy: true },
  { name: 'as shipped, with the repair' },
  { name: 'tidies all the time, repaired', busy: true },
  { name: 'as shipped, with the repair' },
  { name: 'as shipped, with the repair' },
  { name: 'tidies all the time, repaired', busy: true },
  { name: 'as shipped, with the repair' }
]
os.setPriority(0, os.constants.priority.PRIORITY_NORMAL)
for (let n = 1; Date.now() < until; n++) {
  const kase = CASES[(n - 1) % CASES.length]
  const row = { n, name: kase.name }
  const timers = []
  const flagsFile = join(out, `flags-${n}.txt`)
  let appLog = ''
  try {
    const { details: d, metrics, faults } = await measureWeakPc({ exe: resolve(exe), hunt: { models: join(out, '..', 'hunt-models'), page: false, engine: JSON.stringify({ old: kase.old, busy: kase.busy, log: flagsFile }) } })
    const h = d.hunt ?? {}
    appLog = d.appLog ?? ''
    const s = (at) => Math.round((at - h.startedAt) / 100) / 10
    const seen = [...(h.frames ?? []).map((g) => ({ kind: 'frame', ...g })), ...(h.timers ?? []).map((g) => ({ kind: 'timer', ...g }))]
    const long = seen.filter((g) => g.ms >= 300 && g.endedAt < h.stoppedAt)
    Object.assign(row, {
      flags: existsSync(flagsFile) ? readFileSync(flagsFile, 'utf8') : 'not read',
      startedAt: h.startedAt,
      stopAfter: s(h.stoppedAt),
      W: Object.fromEntries(Object.entries(metrics).map(([k, v]) => [k, v.value])),
      faults,
      errors: d.score?.wordErrorRate ?? d.score,
      other: d.otherSide,
      seen: seen.map((g) => ({ ...g, at: s(g.endedAt) })),
      page: h.page && { ...h.page, fromS: s(h.page.from) },
      main: (d.profiles ?? []).filter((p) => p.phase === 'listening').map(({ entry, from, gaps, stalls }) => ({ entry, fromS: s(from), gaps, stalls: stalls.filter((x) => x.ms >= 300) })),
      decode: (d.decodeRows ?? []).map((r) => [s(r.endedAt), r.audioMs, Math.round(r.busyMs), r.pid]),
      processes: h.kinds,
      tail: d.savedText?.slice(-70)
    })
    row.witness = (await ask(h.startedAt, h.stoppedAt)).gaps.map((g) => ({ ...g, at: s(g.endedAt) }))
    if (n <= CASES.length) row.sample = (await ask(h.startedAt + 55_000, h.startedAt + 63_500)).lines
    if (long.length) {
      const from = Math.min(...long.map((g) => g.endedAt - g.ms)) - 1500
      const to = Math.max(...long.map((g) => g.endedAt)) + 1500
      row.lines = (await ask(from, to)).lines
      row.log = String(d.appLog ?? '').split('\n').filter(inside(from - 3000, to)).slice(0, 80)
    }
    console.log(`session ${n} (${kase.name}): W2 ${metrics.W2?.value} W3 ${metrics.W3?.value} errors ${JSON.stringify(row.errors)} tail ${row.tail} longest ${JSON.stringify(long.map((g) => `${g.kind} ${g.ms} ms at ${s(g.endedAt)} s`))} W6 ${metrics.W6?.value} witness ${JSON.stringify(row.witness)}`)
  } catch (error) {
    row.error = String(error?.stack ?? error).slice(0, 600)
    console.log(`session ${n}: ${row.error}`)
  }
  for (const timer of timers) clearInterval(timer)
  os.setPriority(0, PRIORITY_NORMAL)
  writeFileSync(join(out, `session-${String(n).padStart(2, '0')}.json`), JSON.stringify(row))
  if (n === 1 && !row.tail?.trim()) {
    writeFileSync(join(out, 'app.log'), String(appLog).slice(-200_000))
    console.log('the first session heard nothing: stopped')
    process.exit(1)
  }
}
process.exit(0)
