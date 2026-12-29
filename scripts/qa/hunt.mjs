// Throwaway branch. The listening part of the weak-PC proof beside an ordinary program that keeps both processors of the
// weak PC busy: one process per processor, first thread, normal priority, on the same two processors as the app.
import { execFile, execFileSync, spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { measureWeakPc } from './measure-weak-pc.mjs'

const [exe] = process.argv.slice(2)
const value = (name, other) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : other)
const out = resolve(value('--out', 'hunt'))
const until = Date.now() + Number(value('--minutes', '40')) * 60_000
const shift = Number(value('--shift', '0'))
const here = (name) => fileURLToPath(new URL(`./${name}`, import.meta.url))
mkdirSync(out, { recursive: true })
os.setPriority(0, os.constants.priority.PRIORITY_NORMAL)
const ps = (command) => execFileSync('powershell.exe', ['-NoProfile', '-Command', command], { encoding: 'utf8' }).trim()

const witness = new Worker(new URL('./hunt-witness.mjs', import.meta.url), { argv: [out] })
witness.on('error', (error) => console.log(`witness: ${error.message}`))
const ask = (from, to) =>
  new Promise((done) => {
    const timer = setTimeout(() => done({ gaps: [], lines: ['no answer'] }), 10_000)
    witness.once('message', (answer) => (clearTimeout(timer), done(answer)))
    witness.postMessage({ from, to })
  })
await new Promise((done) => setTimeout(done, 6000))

const KEY = 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\PriorityControl'
const asDelivered = ps(`(Get-ItemProperty '${KEY}').Win32PrioritySeparation`)
console.log(`this PC: ${os.cpus().length} processors, ${os.release()}, Win32PrioritySeparation ${asDelivered}`)
/** What Windows does with two busy programs on one processor at this setting. */
async function slices(setting) {
  ps(`Set-ItemProperty '${KEY}' Win32PrioritySeparation ${setting}`)
  const run = () =>
    new Promise((done) => {
      const child = spawn(process.execPath, [here('hunt-slices.mjs')], { stdio: ['ignore', 'pipe', 'inherit'] })
      execFile('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${child.pid}).ProcessorAffinity = 1`], () => {})
      let said = ''
      child.stdout.on('data', (data) => (said += data))
      child.on('close', () => done(said.trim()))
    })
  return Promise.all([run(), run()])
}

const LONG = Number(asDelivered) // a server gives long turns at this value
const SHORT = 0x26 // what Windows 10 and 11 do: short turns, longer ones for the program in front
const CASES = [
  { name: 'nothing else runs', setting: LONG },
  { name: 'busy, long turns', setting: LONG, hog: true },
  { name: 'busy, long turns, window above normal', setting: LONG, hog: true, raise: true },
  { name: 'busy, short turns', setting: SHORT, hog: true },
  { name: 'busy, short turns, window above normal', setting: SHORT, hog: true, raise: true }
]
const hogs = (from, seconds) => {
  const all = [0, 1].map(() => spawn(process.execPath, [here('hunt-hog.mjs'), String(from), String(from + seconds * 1000)], { stdio: 'ignore' }))
  // Bit 0 and bit 1: the two processors the app has.
  execFile('powershell.exe', ['-NoProfile', '-Command', all.map((p, i) => `(Get-Process -Id ${p.pid}).ProcessorAffinity = ${i + 1}`).join('; ')], (error) => error && console.log(`affinity: ${error.message}`))
  return all
}
for (let n = 1; Date.now() < until; n++) {
  const kase = CASES[(n - 1 + shift) % CASES.length]
  const row = { n, name: kase.name, setting: kase.setting }
  row.slices = await slices(kase.setting)
  const timers = []
  let busy = []
  const onStart = (seen) => {
    if (kase.hog) busy = hogs(Date.now() + 3000, 64)
    if (kase.raise) {
      const wait = setInterval(() => {
        const pid = Object.entries(seen.kinds).find(([, kind]) => kind === 'renderer')?.[0]
        if (!pid) return
        clearInterval(wait)
        execFile('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).PriorityClass = 'AboveNormal'; (Get-Process -Id ${pid}).PriorityClass`], (error, said) => (row.raised = String(error?.message ?? said).trim()))
      }, 200)
      timers.push(wait)
    }
  }
  try {
    const { details: d, metrics, faults } = await measureWeakPc({ exe: resolve(exe), hunt: { models: join(out, '..', 'hunt-models'), page: false, onStart } })
    const h = d.hunt ?? {}
    const s = (at) => Math.round((at - h.startedAt) / 100) / 10
    const seen = [...(h.frames ?? []).map((g) => ({ kind: 'frame', ...g })), ...(h.timers ?? []).map((g) => ({ kind: 'timer', ...g }))]
    const long = seen.filter((g) => g.ms >= 300 && g.endedAt < h.stoppedAt)
    Object.assign(row, {
      startedAt: h.startedAt,
      stopAfter: s(h.stoppedAt),
      W: Object.fromEntries(Object.entries(metrics).map(([k, v]) => [k, v.value])),
      faults,
      errors: d.score?.wordErrorRate ?? d.score,
      other: d.otherSide,
      seen: seen.map((g) => ({ ...g, at: s(g.endedAt) })),
      main: (d.profiles ?? []).filter((p) => p.phase === 'listening').map(({ entry, from, gaps, stalls }) => ({ entry, fromS: s(from), gaps, stalls: stalls.filter((x) => x.ms >= 300) })),
      decode: (d.decodeRows ?? []).map((r) => [s(r.endedAt), r.audioMs, Math.round(r.busyMs), r.pid]),
      processes: h.kinds,
      tail: d.savedText?.slice(-70)
    })
    if (n <= CASES.length) row.sample = (await ask(h.startedAt + 20_000, h.startedAt + 28_500)).lines
    console.log(`session ${n} (${kase.name}): W2 ${metrics.W2?.value} W3 ${metrics.W3?.value} W6 ${metrics.W6?.value} errors ${JSON.stringify(row.errors)} raised ${row.raised ?? '-'} slices ${row.slices.join(' ')} longest ${JSON.stringify(long.map((g) => `${g.kind} ${g.ms} ms at ${s(g.endedAt)} s`))}`)
  } catch (error) {
    row.error = String(error?.stack ?? error).slice(0, 600)
    console.log(`session ${n}: ${row.error}`)
  }
  for (const timer of timers) clearInterval(timer)
  for (const program of busy) program.kill()
  writeFileSync(join(out, `session-${String(n).padStart(2, '0')}.json`), JSON.stringify(row))
  if (n === 1 && !row.tail?.trim()) {
    console.log('the first session heard nothing: stopped')
    process.exit(1)
  }
}
process.exit(0)
