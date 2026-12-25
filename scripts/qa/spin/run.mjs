// Throwaway experiment, not for merge. node run.mjs <electron> <out folder> <rounds> <processors> <busy programs>
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const [exe, out, rounds, processors, busy, seconds = '25'] = process.argv.slice(2); mkdirSync(out, { recursive: true })
if (process.platform === 'win32') os.setPriority(os.constants.priority.PRIORITY_NORMAL)
const here = dirname(fileURLToPath(import.meta.url))
const CASES = [
  ['as shipped', { every: 400 }],
  ['no helper threads', { every: 400, js: '--single-threaded-gc' }],
  ['sound at normal priority', { every: 400, off: 'AudioWorkletThreadRealtimePriority' }],
  ['engine decides, as shipped', { every: 0, js: '--stress-incremental-marking' }],
  ['engine decides, no helpers', { every: 0, js: '--stress-incremental-marking --single-threaded-gc' }]
]
const all = new Map(CASES.map(([n]) => [n, { gcs: 0, held: [], frames: [], runs: 0, seconds: 0, steps: 0 }]))
const load = Array.from({ length: Number(busy) }, () => spawn(process.execPath, ['-e', 'for (let x = 0; ; ) x = Math.sqrt(x + 1)'], { stdio: 'ignore' }))
for (let round = 1; round <= Number(rounds); round++)
  for (const [name, c] of CASES) {
    const file = join(out, `${processors}cpu-${round}-${name.replaceAll(/\W+/g, '-')}.json`)
    const child = spawn(exe, [join(here, 'main.cjs')], { stdio: 'ignore', env: { ...process.env, SPIN_OUT: file, SPIN_CASE: JSON.stringify({ ...c, seconds: Number(seconds), trace: round === 1 }) } })
    const timer = setTimeout(() => child.kill(), 120_000); await new Promise((ok) => child.on('exit', ok)); clearTimeout(timer)
    let r; try { r = JSON.parse(readFileSync(file, 'utf8')) } catch { let why = ''; try { why = readFileSync(`${file}.error.txt`, 'utf8') } catch {} console.log('NO RESULT', name, why.slice(0, 400)); continue }
    const a = all.get(name); a.runs++; a.seconds += Number(seconds)
    for (const s of r.sides) { a.gcs += s.gcs; a.steps += s.steps; a.held.push(...s.long.map((x) => x[2])) }
    a.frames.push(...r.frames.map((x) => x[1]))
    if (r.trace) for (const t of r.trace.slice(0, 3)) console.log(`TRACE ${name}: ${t.held}\n   inside: ${t.inside.join('\n           ')}\n   others: ${t.others.join('\n           ')}`)
  }
for (const l of load) l.kill()
const over = (list, ms) => list.filter((x) => x >= ms).length
console.log(`TABLE ${processors} processors, ${busy} busy program(s); machine has ${os.cpus().length}`)
for (const [name, a] of all)
  console.log(`ROW ${name.padEnd(28)} runs ${a.runs}, ${a.seconds} s, steps ${a.steps}, clean-ups asked ${a.gcs} | sound thread held: longest ${Math.max(0, ...a.held)} ms, over 100 ms ${over(a.held, 100)}, over 300 ms ${over(a.held, 300)}, over 1 s ${over(a.held, 1000)} | picture still: longest ${Math.max(0, ...a.frames)} ms, over 300 ms ${over(a.frames, 300)}`)
writeFileSync(join(out, `table-${processors}.json`), JSON.stringify([...all]))
