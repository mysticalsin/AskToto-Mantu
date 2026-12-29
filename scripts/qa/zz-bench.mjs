// Throwaway: what one file call costs, for 2,000 notes and 2,000 small JSON files, by pool size and calls in flight.
import { randomBytes, pbkdf2 } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'

const N = 2000
const lists = (root) => ({
  md: fs.readdirSync(root).filter((n) => n.endsWith('.md')).map((n) => join(root, n)),
  json: fs.readdirSync(join(root, '.brain', 'meetings')).map((n) => join(root, '.brain', 'meetings', n))
})
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1]

if (!isMainThread) {
  const { md, json } = workerData
  const out = []
  for (const f of md) fs.lstatSync(f)
  for (const f of json) { fs.lstatSync(f); const b = fs.readFileSync(f); out.push(b) }
  parentPort.postMessage(out)
} else {
  const [what, dir, count] = process.argv.slice(2)
  const root = dir && resolve(dir)
  if (what === 'make') {
    fs.mkdirSync(join(root, '.brain', 'meetings'), { recursive: true })
    const put = (f, bytes) => { fs.writeFileSync(`${f}.tmp`, bytes); fs.renameSync(`${f}.tmp`, f) }
    for (let i = 0; i < N; i++) {
      put(join(root, `2026-01-01_${String(i).padStart(6, '0')}-x.md`), randomBytes(6000))
      put(join(root, '.brain', 'meetings', `m${String(i).padStart(6, '0')}.json`), randomBytes(2600))
    }
    const { md, json } = lists(root)
    const same = [...md, ...json].filter((f) => { const s = fs.statSync(f); return s.ctimeMs === s.mtimeMs }).length
    const s = fs.statSync(md[7])
    console.log(`written then renamed: change time equals modified time for ${same} of ${2 * N}; one file: modified ${s.mtimeMs}, changed ${s.ctimeMs}`)
  } else if (what === 'run') {
    const at = Number(count)
    const { md, json } = lists(root)
    const each = async (files, run) => {
      let next = 0
      await Promise.all(Array.from({ length: at }, async () => { while (next < files.length) await run(files[next++]) }))
    }
    const measure = async (name, run) => {
      const ms = [], busy = []
      for (let i = 0; i < 5; i++) {
        const u = performance.eventLoopUtilization(), t = performance.now()
        await run()
        ms.push(performance.now() - t); busy.push(performance.eventLoopUtilization(u).active)
      }
      return `${name} ${median(ms).toFixed(0)} (main busy ${median(busy).toFixed(0)})`
    }
    const cells = [
      await measure('lstat', () => each(json, (f) => fsp.lstat(f))),
      await measure('stat', () => each(json, (f) => fsp.stat(f))),
      await measure('realpath', () => each(json, (f) => fsp.realpath(f))),
      await measure('readFile', () => each(json, (f) => fsp.readFile(f))),
      await measure('AS NOW', async () => {
        await each([...md, ...json], (f) => fsp.lstat(f))
        await each(md, (f) => fsp.stat(f))
        await each(md, (f) => fsp.lstat(f))
        await each(json, (f) => fsp.lstat(f))
        await each(json, async (f) => { await fsp.stat(f); await fsp.realpath(f); await fsp.readFile(f) })
      }),
      await measure('ONE LOOK EACH', async () => {
        await each([...md, ...json], (f) => fsp.lstat(f))
        await each(json, (f) => fsp.readFile(f))
      })
    ]
    console.log(`pool ${process.env.UV_THREADPOOL_SIZE}, ${at} at once, ms for ${N} files: ${cells.join(' | ')}`)
  } else if (what === 'workers') {
    const n = Number(count)
    const { md, json } = lists(root)
    const ms = []
    for (let i = 0; i < 5; i++) {
      const t = performance.now()
      await Promise.all(Array.from({ length: n }, (_, k) => new Promise((ok, no) => {
        const w = new Worker(new URL(import.meta.url), { workerData: { md: md.filter((_, j) => j % n === k), json: json.filter((_, j) => j % n === k) } })
        w.once('message', ok); w.once('error', no)
      })))
      ms.push(performance.now() - t)
    }
    console.log(`${n} worker threads with synchronous calls, one look each, with their start: ${median(ms).toFixed(0)} ms`)
  } else if (what === 'env') {
    process.env.UV_THREADPOOL_SIZE = '16'
    const from = performance.now(); const done = []
    await Promise.all(Array.from({ length: 16 }, () => new Promise((ok) => pbkdf2('a', 'b', 300000, 64, 'sha512', () => { done.push(Math.round(performance.now() - from)); ok() }))))
    console.log(`pool size set by the script itself: 16 jobs ended after ${done.join(', ')} ms (first ones together early = still 4 threads)`)
  }
}
