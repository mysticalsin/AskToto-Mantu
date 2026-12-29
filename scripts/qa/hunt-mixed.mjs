// Throwaway: rounds of the long check with recorders. node hunt-mixed.mjs <exe> tab|twelve <minutes>
import { spawn } from 'node:child_process'
import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
const [exe, what, minutes] = process.argv.slice(2)
mkdirSync('hunt', { recursive: true })
const until = Date.now() + Number(minutes) * 60_000
let seen = []
const probe = join(tmpdir(), 'hunt-probe')
let last = performance.now()
let turn = 0
const timed = (kind, run) => {
  const from = performance.now()
  try { run() } catch (error) { kind += ` ${error.code}` }
  const ms = Math.round(performance.now() - from)
  if (ms >= 250) seen.push({ at: Date.now(), kind, ms })
}
setInterval(() => {
  const now = performance.now()
  if (now - last > 350) seen.push({ at: Date.now(), kind: 'clock', ms: Math.round(now - last - 100) })
  timed('write and rename', () => { writeFileSync(`${probe}.tmp`, String(now)); renameSync(`${probe}.tmp`, probe) })
  if (++turn % 10 === 0) timed('fsync', () => { const fd = openSync(`${probe}-sync`, 'w'); try { writeSync(fd, String(now)); fsyncSync(fd) } finally { closeSync(fd) } })
  last = performance.now()
}, 100)
const VARIANTS = { old: { METIS_QA_RULE: 'old' }, new: {}, more: { METIS_QA_G: '1' } }
const order = ['new', 'old', 'more', 'old', 'more', 'new', 'more', 'new', 'old']
for (let i = 1; Date.now() < until; i++) {
  const from = Date.now()
  seen = []
  const at = resolve(`hunt/${i}`)
  const variant = what === 'tab' ? order[(i - 1) % order.length] : 'new'
  const env = { ...process.env, METIS_QA_STALLS: what === 'tab' ? '' : `${at}-stops.jsonl`, METIS_QA_TRACE: `${at}.tsv`, METIS_QA_TRACE_MIN: what === 'tab' ? '0' : '40', METIS_QA_TAB: what === 'tab' ? `${at}-tab` : '', ...VARIANTS[variant] }
  for (const [k, v] of Object.entries(env)) if (v === '') delete env[k]
  const rows = what === 'tab' ? 'fill,start,history,dashboard' : 'fill,start,twelve'
  const child = spawn(process.execPath, ['scripts/qa/zz-long-use-hunt.mjs', exe, '--out', `hunt/${i}`, '--rows', rows], { stdio: 'ignore', env })
  await new Promise((done) => child.once('exit', done))
  const report = `hunt/${i}/long-use.json`
  const all = existsSync(report) ? JSON.parse(readFileSync(report, 'utf8')).rows.filter((r) => r.detail !== 'not reached' && r.seconds) : []
  // Of a tab round only the seconds around the opening are kept.
  if (what === 'tab' && existsSync(`${at}.tsv`)) {
    try {
      const a = Number(readFileSync(`${at}-tab.from`, 'utf8')), b = Number(readFileSync(`${at}-tab.to`, 'utf8'))
      const kept = readFileSync(`${at}.tsv`, 'utf8').split('\n').filter((l) => { const t = Number(l.split('\t')[0]); return t >= a - 300 && t <= b + 300 })
      writeFileSync(`${at}.tab.tsv.gz`, gzipSync(`from\t${a}\nto\t${b}\n${kept.join('\n')}`))
    } catch {}
    rmSync(`${at}.tsv`, { force: true })
  }
  const row = { i, variant, from, seconds: Math.round((Date.now() - from) / 1000), rows: all.map((r) => ({ id: r.id, pass: r.pass, detail: r.pass ? '' : r.detail, figures: (r.figures ?? []).map((f) => [f.what, f.value]), gaps: r.gaps, marks: r.marks })), seen }
  appendFileSync('hunt/all.jsonl', `${JSON.stringify(row)}\n`)
  console.log(JSON.stringify({ ...row, rows: row.rows.map((r) => [r.id, r.pass, r.detail, r.figures.filter(([w]) => /Intelligence|freeze|stopped/.test(w))]) }).slice(0, 1500))
  void statSync
}
process.exit(0)
