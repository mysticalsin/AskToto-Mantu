// Throwaway: the first five rows of the long check again and again, with a recorder in the app and a clock and a disk probe outside it.
import { spawn } from 'node:child_process'
import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
const [exe, what, minutes] = process.argv.slice(2)
mkdirSync('hunt', { recursive: true })
const until = Date.now() + Number(minutes) * 60_000
const seen = []
const probe = join(tmpdir(), 'hunt-probe')
let last = performance.now()
let turn = 0
const timed = (kind, run) => {
  const from = performance.now()
  try { run() } catch (error) { kind += ` ${error.code}` }
  const ms = Math.round(performance.now() - from)
  if (ms >= 300) seen.push({ at: Date.now(), kind, ms })
}
setInterval(() => {
  const now = performance.now()
  if (now - last > 400) seen.push({ at: Date.now(), kind: 'clock', ms: Math.round(now - last - 100) })
  timed('write and rename', () => { writeFileSync(`${probe}.tmp`, String(now)); renameSync(`${probe}.tmp`, probe) })
  if (++turn % 10 === 0) timed('fsync', () => { const fd = openSync(`${probe}-sync`, 'w'); try { writeSync(fd, String(now)); fsyncSync(fd) } finally { closeSync(fd) } })
  last = performance.now()
}, 100)
const lines = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
for (let i = 1; Date.now() < until; i++) {
  const from = Date.now()
  const stops = resolve(`hunt/${i}-stops.jsonl`)
  const args = what === 'press' ? ['scripts/qa/windows-walk.mjs', exe, '--out', `hunt/${i}`] : ['scripts/qa/windows-long-use.mjs', exe, '--out', `hunt/${i}`, '--rows', 'fill,start,history,search,open']
  const child = spawn(process.execPath, args, { stdio: what === 'press' ? 'inherit' : 'ignore', env: { ...process.env, METIS_QA_STALLS: stops, METIS_QA_PRESS_ONLY: '1' } })
  await new Promise((done) => child.once('exit', done))
  const report = `hunt/${i}/${what === 'press' ? 'walk' : 'long-use'}.json`
  const rows = existsSync(report) ? JSON.parse(readFileSync(report, 'utf8')).rows : []
  const row = { i, from, seconds: Math.round((Date.now() - from) / 1000), rows: rows.filter((r) => r.detail !== 'not reached').map((r) => [r.id, r.pass, what === 'press' || !r.pass ? r.detail : '', (r.figures ?? []).filter((f) => /freeze|stopped/.test(f.what)).map((f) => `${f.value} ${f.unit}`).join('; ')]), stops: lines(stops), outside: seen.splice(0) }
  appendFileSync('hunt/all.jsonl', `${JSON.stringify(row)}\n`)
  console.log(JSON.stringify(row).slice(0, 3000))
}
process.exit(0)
