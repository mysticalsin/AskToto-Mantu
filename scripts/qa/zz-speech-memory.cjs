// Throwaway: how much memory the app's own speech service holds after the windows of two measured runs, per processor type.
const { spawnSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const root = path.resolve(__dirname, '..', '..')
const out = path.join(root, 'out-bench')
const work = path.join(os.tmpdir(), 'speech-memory')
const bundle = (entry, name) => {
  const file = path.join(work, `${name}.cjs`)
  require(path.join(root, 'node_modules', 'esbuild')).buildSync({ entryPoints: [path.join(root, entry)], bundle: true, platform: 'node', format: 'cjs', outfile: file, external: ['sherpa-onnx-node', 'electron', '*.node'], alias: { '@shared': path.join(root, 'src/shared') }, logLevel: 'error' })
  return file
}
const mb = (n) => Math.round(n / 1024 ** 2)

async function child(name, rep) {
  // The weak PC of the proof: two processors, 4 GB, 1.5 GB free.
  const cores = os.cpus().slice(0, 2)
  os.cpus = () => cores
  os.totalmem = () => 4 * 1024 ** 3
  os.freemem = () => 1.5 * 1024 ** 3
  process.env.NODE_PATH = path.join(root, 'node_modules')
  require('node:module').Module._initPaths()
  const { attachParakeetHost } = require(path.join(work, 'host.cjs'))
  const files = JSON.parse(fs.readFileSync(path.join(work, 'files.json'), 'utf8'))
  const windows = JSON.parse(fs.readFileSync(path.join(__dirname, 'zz-windows.json'), 'utf8'))[name]
  const pcm = fs.readFileSync(path.join(work, 'speech.wav')).subarray(44)
  const speech = Float32Array.from({ length: pcm.length / 2 }, (_, i) => pcm.readInt16LE(i * 2) / 32768)
  const waiting = new Map()
  let listener
  attachParakeetHost({ on: (_event, f) => (listener = f), start() {}, postMessage: (m) => waiting.get(m.id)?.(m) })
  let nr = 0
  const ask = (m) => new Promise((done) => { const id = `q${++nr}`; waiting.set(id, done); listener({ data: { ...m, id } }) })
  const before = mb(process.memoryUsage().rss)
  const t0 = performance.now()
  const warm = await ask({ type: 'warmup', files })
  if (warm.type !== 'result') throw new Error(JSON.stringify(warm))
  const loaded = mb(process.memoryUsage().rss)
  const loadMs = Math.round(performance.now() - t0)
  const rss = []
  const texts = []
  let at = 0
  let busy = 0
  for (const ms of windows) {
    const length = Math.round(ms * 16)
    if (at + length > speech.length) at = name === 'whole' ? Math.max(0, speech.length - length) : 0
    const cut = speech.slice(at, at + length)
    at += name === 'whole' ? length : Math.round(length / 2)
    const t = performance.now()
    const reply = await ask({ type: 'transcribe', files, pcm: cut.buffer })
    busy += performance.now() - t
    if (reply.type !== 'result') throw new Error(JSON.stringify(reply))
    texts.push(reply.text)
    rss.push(mb(process.memoryUsage().rss))
  }
  const ps = spawnSync('powershell', ['-NoProfile', '-Command', `$p = Get-Process -Id ${process.pid}; "$($p.WorkingSet64) $($p.PrivateMemorySize64) $($p.PeakWorkingSet64)"`], { encoding: 'utf8' }).stdout.trim().split(' ').map(Number).map(mb)
  const { scoreTranscript } = await import(require('node:url').pathToFileURL(path.join(root, 'scripts/qa/weak-pc/speech.mjs')))
  console.log('ROW ' + JSON.stringify({ name, rep, before, loaded, loadMs, rss, workingSet: ps[0], privateBytes: ps[1], peakWorkingSet: ps[2], busyPerSpeech: Math.round((busy / windows.reduce((a, b) => a + b, 0)) * 100) / 100, wer: name === 'whole' ? scoreTranscript(fs.readFileSync(path.join(work, 'reference.txt'), 'utf8'), texts.join(' ')).wer : undefined }))
  process.exit(0)
}

async function main() {
  fs.mkdirSync(work, { recursive: true })
  fs.mkdirSync(out, { recursive: true })
  const cpu = spawnSync('powershell', ['-NoProfile', '-Command', '(Get-CimInstance Win32_Processor | Select-Object -First 1).Name'], { encoding: 'utf8' }).stdout.trim() || os.cpus()[0].model
  bundle('src/main/parakeet-asr-host.ts', 'host')
  const tier = require(bundle('src/shared/whisper-device-tier.ts', 'tier'))
  const spec = Object.values(tier).flatMap((v) => (Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : [])).find((s) => s && s.encoderFile === 'base-encoder.int8.onnx')
  for (const f of spec.files) {
    const url = `https://huggingface.co/${spec.repo}/resolve/${spec.revision}/${f.filename}`
    const bytes = Buffer.from(await (await fetch(url)).arrayBuffer())
    if (createHash('sha256').update(bytes).digest('hex') !== f.sha256) throw new Error(`${f.filename}: wrong content`)
    fs.writeFileSync(path.join(work, f.filename), bytes)
  }
  const tokens = spec.files.find((f) => f.filename.endsWith('.txt')).filename
  fs.writeFileSync(path.join(work, 'files.json'), JSON.stringify({ kind: 'whisper', encoder: path.join(work, spec.encoderFile), decoder: path.join(work, spec.decoderFile), tokens: path.join(work, tokens) }))
  const { loadSpeech } = await import(require('node:url').pathToFileURL(path.join(root, 'scripts/qa/weak-pc/speech.mjs')))
  const speech = loadSpeech(root)
  fs.writeFileSync(path.join(work, 'speech.wav'), speech.wav)
  fs.writeFileSync(path.join(work, 'reference.txt'), speech.reference)
  const rows = []
  for (const name of ['heavy', 'normal', 'heavy', 'normal', 'whole']) {
    const run = spawnSync(process.execPath, [__filename, name, String(rows.length)], { encoding: 'utf8' })
    const line = run.stdout.split('\n').find((l) => l.startsWith('ROW '))
    rows.push(line ? JSON.parse(line.slice(4)) : { name, failed: `${run.stdout}${run.stderr}`.slice(-600) })
    const r = rows.at(-1)
    console.log(`${cpu} | ${name} | loaded ${r.loaded} MB in ${r.loadMs} ms | after the windows ${r.workingSet} MB, private ${r.privateBytes}, highest ${r.peakWorkingSet} | ${r.busyPerSpeech} s per second | ${r.wer ?? ''} ${r.failed ?? ''}`)
  }
  fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify({ cpu, rows }, null, 1))
  if (rows.some((r) => r.failed)) process.exit(1)
}
if (process.argv[2]) child(process.argv[2], process.argv[3]).catch((e) => { console.error(e); process.exit(1) })
else main().catch((e) => { console.error(e); process.exit(1) })
