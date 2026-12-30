// Throwaway. Start is pressed at different moments after the bar is there, on a weak PC (2 processors, 4 GB), with the
// app as it was and as it is now. Is the helper that reads the screen still in the memory of the meeting?
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { connect, overlayTarget } from './lib/cdp.mjs'
import { allowNoSsoOnRunner } from './lib/managed-config.mjs'
import { sampleWindows } from './lib/windows-host.mjs'
import { LIMITS, OWN_TRANSCRIPT, openingShown } from './measure-weak-pc.mjs'
import { keyIsSaved, setLayout } from './measure-windows.mjs'
import { startInJob } from './weak-pc/job.mjs'
import { loadSpeech } from './weak-pc/speech.mjs'

const [oldExe, newExe, shift, minutes] = process.argv.slice(2)
const apps = { before: resolve(oldExe), now: resolve(newExe) }
const until = Date.now() + Number(minutes) * 60_000
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const MOMENTS = [0, 600, 1200, 1800, 2400, 3000, 4000, 5000, 6000, 8000, 11000, 16000]
const BAR = `[...document.querySelectorAll('button')].find((b) => /^Start listening/.test(b.getAttribute('aria-label') || b.title || b.textContent.trim()))`
const speech = loadSpeech(process.cwd())
mkdirSync('hunt', { recursive: true })
const wav = join(resolve('hunt'), '..', 'speech.wav')
writeFileSync(wav, speech.wav)
const removeConfig = allowNoSsoOnRunner(process.env)
const freePort = async () => {
  const server = createServer()
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address()
  await new Promise((done) => server.close(done))
  return port
}
async function run(exe, profile, phase, args, use) {
  const port = await freePort()
  const log = join(profile, 'weak-pc.jsonl')
  const app = await startInJob(exe, { profile, args: [`--remote-debugging-port=${port}`, ...args], env: { METIS_QA_WEAK_PC: '2,4,1.5', METIS_QA_WEAK_PC_LOG: log, METIS_QA_PHASE: phase }, limits: LIMITS })
  let page = null
  try {
    page = await connect(await overlayTarget(port))
    // The bar comes only after the set-up, which the first start ends.
    await page.until(phase === 'first' ? '!!window.toto && document.querySelector("#root")?.childElementCount > 0' : `!!window.toto && !!${BAR}`, 90_000)
    return await use(page, app)
  } finally {
    page?.close()
    await app.stop()
  }
}
const STOP = `document.querySelector('[aria-label="Stop meeting"]')`
const click = async (page, what = BAR) => {
  const point = await page.evaluate(`(() => { const el = ${what}; if (!el) return null; const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()`)
  if (!point) return false
  const [x, y] = point
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
  return true
}
const profiles = {}
for (const name of Object.keys(apps)) {
  profiles[name] = mkdtempSync(join(tmpdir(), `metis-rest-${name}-`))
  // The first start fetches the speech model; the sessions after it start like a person's second day.
  await run(apps[name], profiles[name], 'first', [], async (page) => {
    await setLayout(page, 'bar')
    const model = join(profiles[name], 'whisper-sherpa')
    for (let i = 0; i < 90 && !existsSync(model); i++) await sleep(1000)
    await sleep(25_000)
    console.log(`first start ${name}: model there ${existsSync(model)}, key saved ${await keyIsSaved(profiles[name])}`)
  })
}
const sound = ['--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}%noloop`, '--disable-features=AudioServiceSandbox']
const rows = []
for (let n = 0; Date.now() < until; n++) {
  const moment = MOMENTS[(n + Number(shift) * 3) % MOMENTS.length]
  const order = n % 2 ? ['now', 'before'] : ['before', 'now']
  for (const name of order) {
    const row = { n, name, moment, samples: [] }
    try {
      await run(apps[name], profiles[name], 'listening', sound, async (page, app) => {
        await sleep(moment)
        const startedAt = Date.now()
        if (!(await click(page))) throw new Error('no Start button')
        const s = () => Math.round((Date.now() - startedAt) / 100) / 10
        for (const at of [2, 5, 8, 12, 17, 23, 30]) {
          while (s() < at) {
            if (!row.firstWords && openingShown(speech.reference, await page.evaluate(OWN_TRANSCRIPT).catch(() => ''))) row.firstWords = s()
            await sleep(250)
          }
          const taken = s()
          const { processes } = sampleWindows({ mainPid: app.pid, installRoot: dirname(apps[name]) })
          const mb = (list) => Math.round(list.reduce((sum, p) => sum + (p.rssBytes ?? 0), 0) / 1024 ** 2)
          row.samples.push({ at: taken, all: mb(processes), reader: mb(processes.filter((p) => /win-ocr/.test(p.kind))), node: processes.filter((p) => /NodeService/.test(p.kind)).map((p) => mb([p])) })
        }
        // A proper end, so that the next start has nothing to repair.
        const had = (await page.evaluate('window.toto.recallList()').catch(() => [])).length
        await click(page, STOP)
        for (let i = 0; i < 30; i++) {
          if ((await page.evaluate('window.toto.recallList()').catch(() => [])).length > had) break
          await sleep(500)
        }
      })
    } catch (error) {
      row.error = String(error?.message ?? error).slice(0, 300)
    }
    rows.push(row)
    writeFileSync('hunt/rows.json', JSON.stringify(rows))
    if (rows.length === 4 && rows.every((r) => r.error)) throw new Error(`nothing but errors: ${row.error}`)
    console.log(`${n} ${name} Start after ${moment} ms, first words ${row.firstWords ?? '-'} s | reader MB ${row.samples.map((x) => x.reader).join(' ')} | all MB ${row.samples.map((x) => x.all).join(' ')} ${row.error ?? ''}`)
  }
}
for (const name of Object.keys(apps)) {
  const of = rows.filter((r) => r.name === name && !r.error)
  const late = of.filter((r) => r.samples.filter((x) => x.at >= 12).some((x) => x.reader > 0))
  const peak = of.map((r) => Math.max(...r.samples.map((x) => x.all))).sort((a, b) => a - b)
  console.log(`${name}: ${of.length} meetings, the reader still there 12 s or more after Start in ${late.length}; most memory ${peak[Math.floor(peak.length / 2)]} MB in the middle, ${peak.at(-1)} at worst; errors ${rows.filter((r) => r.name === name && r.error).length}`)
}
const audit = join(profiles.now, 'logs', 'audit.log')
if (existsSync(audit)) console.log('fatal lines', readFileSync(audit, 'utf8').split('\n').filter((line) => /"fatal"\s*:\s*true/.test(line)).length)
removeConfig()
process.exit(0)
