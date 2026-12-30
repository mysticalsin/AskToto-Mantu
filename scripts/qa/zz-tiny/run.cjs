// Throwaway: TinyASR against the speech models the app has, on two processors of a hosted Windows PC.
const { spawnSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const zlib = require('node:zlib')
const { pathToFileURL } = require('node:url')

const root = path.resolve(__dirname, '..', '..', '..')
const out = path.join(root, 'out-bench')
const work = path.join(os.tmpdir(), 'tiny-bench')
const QUICK = process.env.QUICK === '1'
const MACHINE = Number(process.env.MACHINE || 1)
const SR = 16000
const mjs = (file) => import(pathToFileURL(path.join(root, file)))
const mb = (bytes) => Math.round(bytes / 1024 ** 2)
const ps = (command) => spawnSync('powershell', ['-NoProfile', '-Command', command], { encoding: 'utf8' }).stdout.trim()
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)

// ---------------------------------------------------------------- app engines, one process per engine and language
async function child(engine, lang) {
  // The weak PC of the proof: two processors, 4 GB, 1.5 GB free.
  const cores = os.cpus().slice(0, 2)
  os.cpus = () => cores
  os.totalmem = () => 4 * 1024 ** 3
  os.freemem = () => 1.5 * 1024 ** 3
  process.env.NODE_PATH = path.join(root, 'node_modules')
  require('node:module').Module._initPaths()
  const { attachParakeetHost } = require(path.join(work, 'host.cjs'))
  const files = JSON.parse(fs.readFileSync(path.join(work, `files-${engine}.json`), 'utf8'))
  const items = fs.readFileSync(path.join(work, `list-${engine}-${lang}.tsv`), 'utf8').split('\n').filter(Boolean).map((l) => l.split('\t'))
  const waiting = new Map()
  let listener
  attachParakeetHost({ on: (_e, f) => (listener = f), start() {}, postMessage: (m) => waiting.get(m.id)?.(m) })
  let nr = 0
  const ask = (m) => new Promise((done) => { const id = `q${++nr}`; waiting.set(id, done); listener({ data: { ...m, id } }) })
  // The app gives Parakeet a French hint only.
  const hint = engine === 'parakeet' && lang !== 'fr' ? {} : { language: lang }
  const print = (o) => console.log(JSON.stringify(o))
  const t0 = performance.now()
  const warm = await ask({ type: 'warmup', files, ...hint })
  if (warm.type !== 'result') throw new Error(JSON.stringify(warm))
  print({ load_ms: performance.now() - t0, ws: process.memoryUsage().rss })
  for (const [id, file] of items) {
    const b = fs.readFileSync(file)
    const pcm = b.buffer.slice(b.byteOffset, b.byteOffset + b.length)
    const at = performance.now()
    const reply = await ask({ type: 'transcribe', files, pcm, ...hint })
    const ms = performance.now() - at
    if (reply.type !== 'result') print({ id, ms, slowest: ms, text: '', failed: reply.message })
    else print({ id, ms, slowest: ms, text: reply.text })
  }
  const [ws, priv, peak] = ps(`$p = Get-Process -Id ${process.pid}; "$($p.WorkingSet64) $($p.PrivateMemorySize64) $($p.PeakWorkingSet64)"`).split(' ').map(Number)
  print({ end: true, ws, private: priv, peak })
  process.exit(0)
}

// ---------------------------------------------------------------- downloads and audio
async function download(url, dest, sha256) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const hash = createHash('sha256')
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      const fd = fs.openSync(dest, 'w')
      for await (const chunk of res.body) { hash.update(chunk); fs.writeSync(fd, chunk) }
      fs.closeSync(fd)
      const got = hash.digest('hex')
      if (sha256 && got !== sha256) throw new Error(`wrong content ${got}`)
      return dest
    } catch (error) {
      if (attempt === 3) throw new Error(`${url}: ${error.message}`)
    }
  }
}

function readWav(file) {
  const b = fs.readFileSync(file)
  let at = 12
  let format, channels, rate, bits
  while (at + 8 <= b.length) {
    const id = b.toString('ascii', at, at + 4)
    const size = b.readUInt32LE(at + 4)
    const body = at + 8
    if (id === 'fmt ') {
      format = b.readUInt16LE(body); channels = b.readUInt16LE(body + 2); rate = b.readUInt32LE(body + 4); bits = b.readUInt16LE(body + 14)
      if (format === 0xfffe) format = b.readUInt16LE(body + 24)
    }
    if (id === 'data') {
      if (channels !== 1 || rate !== SR) throw new Error(`${file}: ${channels} channels at ${rate} Hz`)
      const n = Math.floor(Math.min(size, b.length - body) / (bits / 8))
      const out = new Float32Array(n)
      if (format === 3 && bits === 32) for (let i = 0; i < n; i++) out[i] = b.readFloatLE(body + i * 4)
      else if (format === 1 && bits === 16) for (let i = 0; i < n; i++) out[i] = b.readInt16LE(body + i * 2) / 32768
      else throw new Error(`${file}: format ${format}, ${bits} bits`)
      return out
    }
    at = body + size + (size & 1)
  }
  throw new Error(`${file}: no data`)
}

/** Seeded generator (mulberry32). */
function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const concat = (parts) => {
  const all = new Float32Array(parts.reduce((s, p) => s + p.length, 0))
  let at = 0
  for (const p of parts) { all.set(p, at); at += p.length }
  return all
}

/** Utterances one after the other, 0.6 to 1.0 s of digital silence between them. */
function makeTrack(utterances, seed) {
  const r = random(seed)
  const parts = [new Float32Array(SR / 2)]
  let at = SR / 2
  const spans = []
  for (const u of utterances) {
    spans.push({ start: at, end: at + u.samples.length, text: u.text })
    const gap = new Float32Array(Math.round((0.6 + 0.4 * r()) * SR))
    parts.push(u.samples, gap)
    at += u.samples.length + gap.length
  }
  parts.push(new Float32Array(SR))
  return { audio: concat(parts), spans }
}

async function fleurs(code, lang) {
  const base = `https://huggingface.co/datasets/google/fleurs/resolve/70bb2e84b976b7e960aa89f1c648e09c59f894dd/data/${code}`
  const dir = path.join(work, code)
  const tar = await download(`${base}/audio/test.tar.gz`, path.join(dir, 'test.tar.gz'))
  const tsv = fs.readFileSync(await download(`${base}/test.tsv`, path.join(dir, 'test.tsv')), 'utf8')
  const x = spawnSync('tar', ['-xzf', tar, '-C', dir], { encoding: 'utf8' })
  if (x.status !== 0) throw new Error(`tar: ${x.stderr}`)
  const found = new Map()
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : found.set(e.name, path.join(d, e.name))))
  walk(dir)
  const seen = new Set()
  const rows = []
  for (const line of tsv.split('\n').filter(Boolean)) {
    const [id, file, raw, , , samples] = line.split('\t')
    if (seen.has(id) || !found.has(file)) continue
    seen.add(id)
    rows.push({ id, file: found.get(file), text: raw, samples: Number(samples) })
  }
  const r = random(lang === 'en' ? 101 : 202)
  for (let i = rows.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [rows[i], rows[j]] = [rows[j], rows[i]] }
  // Each machine takes its own consecutive block of about five minutes.
  let at = 0
  for (let machine = 1; ; machine++) {
    const block = []
    let seconds = 0
    while (seconds < (QUICK ? 40 : 300) && at < rows.length) { const u = rows[at++]; block.push(u); seconds += u.samples / SR + 0.8 }
    if (!block.length) throw new Error('not enough utterances')
    if (machine === MACHINE) {
      log(`${code}: ${rows.length} sentences, ${block.length} in this track`)
      return block.map((u) => ({ text: u.text, samples: readWav(u.file) }))
    }
  }
}

async function meeting() {
  const dir = path.join(work, 'ami')
  const wav = await download('https://groups.inf.ed.ac.uk/ami/AMICorpusMirror/amicorpus/ES2004a/audio/ES2004a.Mix-Headset.wav', path.join(dir, 'a.wav'))
  const zip = await download('https://groups.inf.ed.ac.uk/ami/AMICorpusAnnotations/ami_public_manual_1.6.2.zip', path.join(dir, 'a.zip'))
  const x = spawnSync('tar', ['-xf', zip, '-C', dir], { encoding: 'utf8' })
  if (x.status !== 0) throw new Error(`tar: ${x.stderr}`)
  const seconds = QUICK ? 60 : 600
  const words = []
  for (const who of ['A', 'B', 'C', 'D']) {
    const xml = fs.readFileSync(path.join(dir, 'words', `ES2004a.${who}.words.xml`), 'latin1')
    for (const [, attrs, text] of xml.matchAll(/<w ([^>]*)>([^<]*)<\/w>/g)) {
      const start = Number(/starttime="([\d.]+)"/.exec(attrs)?.[1])
      const end = Number(/endtime="([\d.]+)"/.exec(attrs)?.[1])
      if (/punc="true"/.test(attrs) || !(start < seconds)) continue
      words.push({ start, end: end || start, text: text.replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&') })
    }
  }
  words.sort((a, b) => a.start - b.start)
  if (words.length < 20) throw new Error(`only ${words.length} words read`)
  return { audio: readWav(wav).slice(0, seconds * SR), spans: words.map((w) => ({ start: Math.round(w.start * SR), end: Math.round(w.end * SR), text: w.text })), words: true }
}

// ---------------------------------------------------------------- the app's own window cutting
function worklet(bundle) {
  const { WHISPER_WORKLET_SRC } = require(bundle('src/renderer/src/lib/whisper-worklet-src.ts', 'worklet'))
  let Processor
  const messages = []
  class Base { constructor() { this.port = { onmessage: null, postMessage: (m) => messages.push(m) } } }
  new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', WHISPER_WORKLET_SRC)(Base, (_n, c) => (Processor = c), SR)
  return (audio) => {
    messages.length = 0
    const node = new Processor({ processorOptions: { spool: true, skipPartials: false, sourceSampleRate: SR } })
    // What the worklet's own gate refused, with its level.
    const refused = []
    const keepable = node.keepable
    node.keepable = function (n) {
      const kept = keepable.call(this, n)
      if (!kept && n > SR / 2) {
        let s = 0
        for (let i = 0; i < n; i++) s += this.buf[i] * this.buf[i]
        refused.push({ seconds: Math.round((10 * n) / SR) / 10, rms: Math.round(Math.sqrt(s / n) * 10000) / 10000 })
      }
      return kept
    }
    for (let at = 0; at < audio.length; at += 128) node.process([[audio.subarray(at, at + 128)]])
    node.port.onmessage({ data: { type: 'seal-and-flush', requestId: 'end' } })
    // What the worklet heard, after its gain: the windows are exact pieces of it.
    const heard = concat(messages.filter((m) => m.type === 'spool').map((m) => Float32Array.from(m.pcm, (v) => v / 32767)))
    const int = (v) => Math.max(-32768, Math.min(32767, Math.round((v > 1 ? 1 : v < -1 ? -1 : v) * 32767)))
    const pcm = Int16Array.from(heard, (v) => Math.round(v * 32767))
    const finals = []
    const partials = []
    let cursor = 0
    let lost = 0
    for (const m of messages) {
      if (!m.audio) continue
      if (m.partial) { partials.push(m.audio); continue }
      // Found by its loudest 50 ms, then checked whole: a window that starts in silence would match anywhere.
      const want = Int16Array.from(m.audio, int)
      let loud = 0
      for (let i = 1; i < want.length; i++) if (Math.abs(want[i]) > Math.abs(want[loud])) loud = i
      const from = Math.max(0, Math.min(want.length - 800, loud - 400))
      const same = (s, a, b) => { for (let k = a; k < b; k++) if (pcm[s + k] !== want[k]) return false; return true }
      let start = -1
      for (let s = cursor; s + want.length <= pcm.length && start < 0; s++) if (same(s, from, from + 800) && same(s, 0, want.length)) start = s
      if (start < 0) { lost++; start = cursor }
      finals.push({ audio: m.audio, start, before: heard.slice(Math.max(0, start - SR), start) })
      cursor = start + m.audio.length
    }
    if (lost) throw new Error(`${lost} windows not found in the heard audio`)
    return { finals, partials, refused }
  }
}

// ---------------------------------------------------------------- scoring
function errorsOf(normalise, reference, hypothesis) {
  const a = normalise(reference)
  const b = normalise(hypothesis)
  let prev = Int32Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = new Int32Array(b.length + 1)
    cur[0] = i
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    prev = cur
  }
  return { errors: prev[b.length], words: a.length }
}

// ---------------------------------------------------------------- main
async function main() {
  fs.mkdirSync(work, { recursive: true })
  fs.mkdirSync(out, { recursive: true })
  const exe = path.join(__dirname, 'rust', 'target', 'release', 'zz-tiny.exe')
  const cpu = ps('(Get-CimInstance Win32_Processor | Select-Object -First 1).Name') || os.cpus()[0].model
  const affinity = Number(ps(`(Get-Process -Id ${process.pid}).ProcessorAffinity`))
  log(cpu, 'logical processors', os.cpus().length, 'affinity mask', affinity, 'machine', MACHINE)
  const result = { machine: MACHINE, cpu, logical: os.cpus().length, affinity, quick: QUICK, rows: [], notMeasured: [] }
  const examples = {}
  const save = () => {
    fs.writeFileSync(path.join(out, `result-${MACHINE}.json`), JSON.stringify(result, null, 1))
    fs.writeFileSync(path.join(out, `examples-${MACHINE}.json`), JSON.stringify(examples, null, 1))
  }

  const bundle = (entry, name) => {
    const file = path.join(work, `${name}.cjs`)
    require(path.join(root, 'node_modules', 'esbuild')).buildSync({ entryPoints: [path.join(root, entry)], bundle: true, platform: 'node', format: 'cjs', outfile: file, external: ['sherpa-onnx-node', 'electron', '*.node'], alias: { '@shared': path.join(root, 'src/shared') }, logLevel: 'error' })
    return file
  }
  const { normaliseWords, scoreTranscript, CLIP_IDS, wavFromClips } = await mjs('scripts/qa/weak-pc/speech.mjs')

  // ---- models
  const tinyBase = 'https://huggingface.co/TelegramMessenger/TinyASR/resolve/0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239/models'
  const tiny = {}
  for (const [key, file, sha] of [
    ['en', 'en-es-it-pt.tzf.gz', '7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20'],
    ['fr', 'fr-de.tzf.gz', 'bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226'],
    ['vad', 'silero_vad.onnx.gz', '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13'],
    ['lid', 'tinylid.bin.gz', '40237963d6012b31ac8a62a3efe887f0a1a1a07ed6dd99bf0b3e48b739029876']
  ]) {
    const gz = await download(`${tinyBase}/${file}`, path.join(work, 'tiny', file), sha)
    tiny[key] = gz.slice(0, -3)
    fs.writeFileSync(tiny[key], zlib.gunzipSync(fs.readFileSync(gz)))
    result[`bytes_${key}`] = { download: fs.statSync(gz).size, unpacked: fs.statSync(tiny[key]).size }
  }
  bundle('src/main/parakeet-asr-host.ts', 'host')
  const tiers = (file, name, id) => {
    const mod = require(bundle(file, name))
    return Object.values(mod).flatMap((v) => (v && typeof v === 'object' ? Object.values(v) : [])).find((s) => s && s.encoderFile === id)
  }
  const fromTier = async (engine, spec) => {
    const dir = path.join(work, engine)
    for (const f of spec.files) await download(`https://huggingface.co/${spec.repo}/resolve/${spec.revision}/${f.filename}`, path.join(dir, f.filename), f.sha256)
    const tokens = spec.tokensFile || spec.files.find((f) => f.filename.endsWith('.txt')).filename
    fs.writeFileSync(path.join(work, `files-${engine}.json`), JSON.stringify({ kind: engine, encoder: path.join(dir, spec.encoderFile), decoder: path.join(dir, spec.decoderFile), tokens: path.join(dir, tokens) }))
    log('model ready', engine)
  }
  await fromTier('whisper', tiers('src/shared/whisper-device-tier.ts', 'wtier', 'base-encoder.int8.onnx'))
  await fromTier('cohere', tiers('src/shared/cohere-device-tier.ts', 'ctier', 'encoder.onnx'))
  {
    const { parakeetPlan } = await mjs('scripts/lib/asr-pins.mjs')
    const plan = parakeetPlan().filter((f) => !f.dest.endsWith('.wav'))
    for (const f of plan) await download(f.url, path.join(work, 'parakeet', path.basename(f.dest)), f.sha256)
    const at = (n) => path.join(work, 'parakeet', n)
    fs.writeFileSync(path.join(work, 'files-parakeet.json'), JSON.stringify({ encoder: at('encoder.int8.onnx'), decoder: at('decoder.int8.onnx'), joiner: at('joiner.int8.onnx'), tokens: at('tokens.txt') }))
    log('model ready parakeet')
  }
  const budget = require(bundle('src/shared/device-budget.ts', 'budget'))
  const appThreads = budget.listeningAsrThreads(2, 4)
  result.tinyThreads = appThreads

  // ---- speech
  const sets = []
  sets.push({ name: 'fleurs-en', lang: 'en', ...makeTrack(await fleurs('en_us', 'en'), 11 + MACHINE) })
  sets.push({ name: 'fleurs-fr', lang: 'fr', ...makeTrack(await fleurs('fr_fr', 'fr'), 21 + MACHINE) })
  const bench = path.join(root, 'test-fixtures', 'asr-bench')
  const manifest = JSON.parse(fs.readFileSync(path.join(bench, 'manifest.json'), 'utf8'))
  for (const lang of ['en', 'fr']) {
    const utterances = CLIP_IDS.filter((id) => id.startsWith(`${lang}-`)).map((id) => {
      const b = fs.readFileSync(path.join(bench, 'pcm', `${id}.f32`))
      return { text: manifest.clips.find((c) => c.id === id).reference, samples: new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)) }
    })
    // The same gap as the app's own weak-PC recording (wavFromClips): one second.
    const wav = wavFromClips(utterances.map((u) => u.samples))
    let at = SR / 2
    const spans = utterances.map((u) => { const s = { start: at, end: at + u.samples.length, text: u.text }; at += u.samples.length + SR; return s })
    sets.push({ name: `app-${lang}`, lang, audio: concat([Float32Array.from({ length: (wav.length - 44) / 2 }, (_, i) => wav.readInt16LE(44 + i * 2) / 32768), new Float32Array(SR)]), spans })
  }
  try {
    sets.push({ name: 'meeting', lang: 'en', ...(await meeting()) })
  } catch (error) {
    result.notMeasured.push(`meeting: ${error.message}`)
    log('meeting not measured:', error.message)
  }

  const cut = worklet(bundle)
  const f32 = (name, samples) => {
    const file = path.join(work, 'audio', name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength))
    return file
  }
  const overlap = (a, b, c, d) => Math.max(0, Math.min(b, d) - Math.max(a, c))
  for (const set of sets) {
    const { finals, partials, refused } = cut(set.audio)
    set.refused = refused
    // Which utterances the cutting handed on: at least half of their time lies inside final windows.
    set.heard = set.spans.map((u) => finals.reduce((s, w) => s + overlap(w.start, w.start + w.audio.length, u.start, u.end), 0) >= (u.end - u.start) / 2)
    const level = (u) => { let s = 0; for (let i = u.start; i < u.end; i++) s += set.audio[i] * set.audio[i]; return Math.round(Math.sqrt(s / (u.end - u.start)) * 10000) / 10000 }
    if (!set.words) {
      set.utterances = set.spans.map((u, i) => ({ seconds: Math.round((10 * (u.end - u.start)) / SR) / 10, rms: level(u), heard: set.heard[i] }))
      log(set.name, 'utterances [s, rms, handed on]', JSON.stringify(set.utterances.slice(0, 40).map((u) => [u.seconds, u.rms, u.heard ? 1 : 0])))
    }
    log(set.name, 'windows [start, end]', JSON.stringify(finals.slice(0, 30).map((w) => [+(w.start / SR).toFixed(1), +((w.start + w.audio.length) / SR).toFixed(1)])), 'refused', JSON.stringify(refused.slice(0, 20)))
    set.windows = (QUICK ? finals.slice(0, 3) : finals).map((w, i) => {
      const id = `${set.name}/${i}`
      const end = w.start + w.audio.length
      const speech = set.spans.reduce((s, u) => s + overlap(w.start, end, u.start, u.end), 0) >= SR / (set.words ? 5 : 2)
      return { ...w, id, end, speech }
    })
    set.partials = QUICK ? partials.slice(0, 2) : partials
    set.reference = set.spans.filter((u) => !QUICK || u.start < (set.windows.at(-1)?.end ?? 0)).map((u) => u.text).join(' ')
    // Seconds of speech: the time covered by utterances (meeting: by words, overlaps counted once).
    let to = 0
    set.speechSeconds = set.spans.reduce((s, u) => { const n = Math.max(0, u.end - Math.max(u.start, to)); to = Math.max(to, u.end); return s + n }, 0) / SR
    log(set.name, `${(set.audio.length / SR).toFixed(0)} s, ${set.windows.length} final windows, ${set.partials.length} partial windows, ${set.speechSeconds.toFixed(0)} s of speech`)
  }
  result.sets = sets.map((s) => ({ name: s.name, refused: s.refused, utterances: s.utterances, heardUtterances: s.heard.filter(Boolean).length, allUtterances: s.spans.length, seconds: s.audio.length / SR, speechSeconds: s.speechSeconds, finals: s.windows.length, finalSeconds: s.windows.reduce((a, w) => a + w.audio.length, 0) / SR, words: normaliseWords(s.reference).length }))

  if (process.env.DIAG === '1') return save()

  // ---- quiet and noise: 20 windows each of 6 s
  const noise = []
  const r = random(7)
  for (let i = 0; i < (QUICK ? 1 : 20); i++) {
    noise.push({ id: `noise/silence-${i}`, audio: new Float32Array(6 * SR) })
    const level = 0.002 + 0.018 * (i / 19)
    noise.push({ id: `noise/soft-noise-${i}`, audio: Float32Array.from({ length: 6 * SR }, () => (r() * 2 - 1) * level * 1.732) })
    const hz = 200 + i * 95
    const loud = 0.02 + 0.004 * i
    noise.push({ id: `noise/tone-${i}`, audio: Float32Array.from({ length: 6 * SR }, (_, n) => loud * Math.sin((2 * Math.PI * hz * n) / SR)) })
  }

  // ---- the lists of each variant
  const PAD = new Float32Array(SR / 2)
  const variants = {
    raw: (w) => [w.audio, 0],
    pad: (w) => [concat([PAD, w.audio, PAD]), 0],
    ctx: (w) => [concat([w.before, w.audio, PAD]), w.before.length / SR]
  }
  const lines = {}
  for (const set of sets) {
    for (const [v, make] of Object.entries(variants)) {
      lines[`${v}/${set.name}`] = set.windows.map((w) => { const [a, keep] = make(w); return `${w.id}\t${f32(`${v}/${w.id}`, a)}\t${keep}` })
    }
    lines[`track/${set.name}`] = [`${set.name}/track\t${f32(`track/${set.name}`, set.audio)}\t0`]
  }
  for (const v of ['raw', 'pad']) lines[`${v}/noise`] = noise.map((w) => `${w.id}\t${f32(`${v}/${w.id}`, variants[v](w)[0])}\t0`)

  const parse = (run) => {
    const all = String(run.stdout || '').split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l))
    const end = all.find((o) => o.end)
    const failed = end ? undefined : `status ${run.status} signal ${run.signal} ${run.error?.message || ''} ${String(run.stderr).slice(-600)}`
    return { load: all.find((o) => o.load_ms !== undefined), items: all.filter((o) => o.id !== undefined), end, failed }
  }
  const spawn = (file, args, env) => parse(spawnSync(file, args, { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 15 * 60_000, env: { ...process.env, ...env } }))

  const score = (row, set, items) => {
    const byId = new Map(items.map((i) => [i.id, i]))
    const track = byId.get(`${set.name}/track`)
    const got = track ? [track] : set.windows.map((w) => byId.get(w.id)).filter(Boolean)
    const complete = got.length === (track ? 1 : set.windows.length)
    const hypothesis = got.map((i) => i.text).join(' ')
    const reference = QUICK && track ? set.spans.map((u) => u.text).join(' ') : set.reference
    const s = errorsOf(normaliseWords, reference, hypothesis)
    const ms = got.reduce((a, i) => a + i.ms, 0)
    const heard = errorsOf(normaliseWords, set.spans.filter((_, i) => set.heard[i]).map((u) => u.text).join(' '), hypothesis)
    Object.assign(row, {
      heardErrors: set.words || track ? null : heard.errors,
      heardWords: set.words || track ? null : heard.words,
      complete,
      errors: s.errors,
      words: s.words,
      wordsLost: scoreTranscript(reference, hypothesis).wordsLost,
      emptyWindows: track ? null : set.windows.filter((w) => w.speech && !byId.get(w.id)?.text).length,
      speechWindows: track ? null : set.windows.filter((w) => w.speech).length,
      decodeMs: Math.round(ms),
      perSpeechSecond: Math.round((ms / 1000 / set.speechSeconds) * 1000) / 1000,
      slowestMs: Math.round(Math.max(0, ...got.map((i) => i.slowest))),
      failedWindows: got.filter((i) => i.failed).length
    })
    // Ten examples: for each of the first ten utterances, what came out for the windows (or words) inside it.
    if (!set.words) {
      examples[`${row.row} ${set.name}`] = set.spans.slice(0, 10).map((u) => {
        const inside = (at) => at >= u.start - SR * 0.4 && at < u.end + SR * 0.2
        const hyp = track
          ? (track.words || []).filter(([t]) => inside(t * SR)).map(([, w]) => w).join(' ')
          : set.windows.filter((w) => inside((w.start + w.end) / 2)).map((w) => byId.get(w.id)?.text ?? '').join(' | ')
        return { reference: u.text, hypothesis: hyp }
      })
    } else {
      examples[`${row.row} ${set.name}`] = got.slice(20, 30).map((i) => ({ id: i.id, hypothesis: i.text }))
    }
  }

  const record = (name, lang, mine, run, extra) => {
    for (const set of mine) {
      const row = { row: name, set: set.name, lang, ...extra }
      row.loadMs = run.load ? Math.round(run.load.load_ms) : null
      row.loadedMB = run.load ? mb(run.load.ws) : null
      row.endMB = run.end ? mb(run.end.ws) : null
      row.peakMB = run.end ? mb(run.end.peak) : null
      row.privateMB = run.end ? mb(run.end.private) : null
      row.failed = run.failed
      if (run.items.some((i) => i.id.startsWith(`${set.name}/`))) score(row, set, run.items)
      else row.failed ||= 'no output'
      result.rows.push(row)
      log(name, set.name, row.failed ? `FAILED ${row.failed}` : `WER ${((100 * row.errors) / row.words).toFixed(1)} % lost ${row.wordsLost} empty ${row.emptyWindows} | ${row.perSpeechSecond} s per s | slowest ${row.slowestMs} ms | peak ${row.peakMB} MB`)
    }
    save()
  }

  const noiseOut = {}
  const keepNoise = (name, lang, run) => {
    const got = run.items.filter((i) => i.id.startsWith('noise/'))
    if (!got.length) return
    noiseOut[`${name} ${lang}`] = Object.fromEntries(['silence', 'soft-noise', 'tone'].map((kind) => {
      const these = got.filter((i) => i.id.startsWith(`noise/${kind}`))
      return [kind, { windows: these.length, withText: these.filter((i) => i.text).length, texts: [...new Set(these.map((i) => i.text).filter(Boolean))].slice(0, 8) }]
    }))
    result.noise = noiseOut
  }

  const NOAVX = { TINYASR_X86: 'sse2', TINYASR_INT8: '0' }
  const tinyRows = [
    ['tiny-file-raw-b4', 'file4', 'raw', appThreads],
    ['tiny-file-pad-b4', 'file4', 'pad', appThreads],
    ['tiny-file-pad-b1', 'file1', 'pad', appThreads],
    ['tiny-file-ctx-b4', 'file4', 'ctx', appThreads],
    ['tiny-session-window', 'session', 'raw', appThreads],
    ['tiny-session-track', 'sessiontrack', 'track', appThreads],
    ['tiny-file-track', 'file4', 'track', appThreads],
    ['tiny-noavx', 'file4', 'pad', appThreads, NOAVX],
    ['tiny-2-threads', 'file4', 'pad', 2]
  ]
  for (const [name, mode, variant, threads, env] of tinyRows) {
    for (const lang of ['en', 'fr']) {
      // The meeting is left out of the two extra rows to keep the run short.
      const mine = sets.filter((s) => s.lang === lang && !(s.words && (name === 'tiny-noavx' || name === 'tiny-2-threads')))
      const withNoise = ['tiny-file-raw-b4', 'tiny-file-pad-b4', 'tiny-session-window'].includes(name)
      const list = [...mine.flatMap((s) => lines[`${variant}/${s.name}`]), ...(withNoise ? lines[`${variant}/noise`] : [])]
      const file = path.join(work, `list-${name}-${lang}.tsv`)
      fs.writeFileSync(file, list.join('\n'))
      const run = spawn(exe, ['run', mode, tiny[lang], tiny.vad, lang, String(threads), file], env)
      record(name, lang, mine, run, { threads })
      keepNoise(name, lang, run)
    }
  }

  for (const engine of ['whisper', 'parakeet', 'cohere']) {
    for (const lang of ['en', 'fr']) {
      const mine = sets.filter((s) => s.lang === lang)
      const list = [...mine.flatMap((s) => lines[`raw/${s.name}`]), ...(lang === 'en' ? lines['raw/noise'] : [])]
      fs.writeFileSync(path.join(work, `list-${engine}-${lang}.tsv`), list.join('\n'))
      const run = spawn(process.execPath, [__filename, engine, lang])
      const name = { whisper: 'whisper-base', parakeet: 'parakeet', cohere: 'cohere-nano' }[engine]
      record(name, lang, mine, run, {})
      keepNoise(name, lang, run)
    }
  }

  // ---- language detection
  const lidItems = []
  for (const set of sets) {
    for (const w of set.windows) lidItems.push({ kind: 'final', truth: set.lang, set: set.name, id: w.id, audio: w.audio })
    // Interim windows: the worklet's own (0.64 s), and the first 1.2, 1.8 and 2.5 s of each final window that is longer.
    set.partials.forEach((a, i) => lidItems.push({ kind: 'interim 0.64 s', truth: set.lang, set: set.name, id: `${set.name}/p${i}`, audio: a }))
    for (const s of [1.2, 1.8, 2.5]) for (const w of set.windows) if (w.audio.length >= s * SR) lidItems.push({ kind: `interim ${s} s`, truth: set.lang, set: set.name, id: `${w.id}@${s}`, audio: w.audio.subarray(0, s * SR) })
  }
  for (const w of noise) lidItems.push({ kind: 'noise', truth: null, set: 'noise', id: w.id, audio: w.audio })
  {
    const file = path.join(work, 'list-lid.tsv')
    fs.writeFileSync(file, lidItems.map((w) => `${w.id}\t${f32(`lid/${w.id}`, w.audio)}\t0`).join('\n'))
    const run = spawn(exe, ['lid', tiny.lid, tiny.vad, file])
    const byId = new Map(run.items.map((i) => [i.id, i]))
    const groups = {}
    for (const w of lidItems) {
      const got = byId.get(w.id)
      if (!got) continue
      const key = `${w.kind} | ${w.set === 'noise' ? w.id.replace(/^noise\/|-\d+$/g, '') : `${w.set === 'meeting' ? 'meeting ' : ''}${w.truth}`}`
      const g = (groups[key] ||= { windows: 0, rightTwo: 0, noneTwo: 0, rightAll: 0, noneAll: 0, ms: 0, maxMs: 0, wrongAll: {} })
      g.windows++
      g.ms += got.ms
      g.maxMs = Math.max(g.maxMs, got.ms)
      const [two, , all] = [got.two[0], null, got.all[0]]
      if (!two) g.noneTwo++
      else if (two === w.truth) g.rightTwo++
      if (!all) g.noneAll++
      else if (all === w.truth) g.rightAll++
      else g.wrongAll[all] = (g.wrongAll[all] || 0) + 1
    }
    result.lid = { loadMs: run.load?.load_ms, languages: run.load?.languages, loadedMB: run.load && mb(run.load.ws), peakMB: run.end && mb(run.end.peak), failed: run.failed, groups }
    log('lid', JSON.stringify(result.lid).slice(0, 1500))
    save()
  }

  // ---- two models at once
  {
    const en = sets[0].windows.slice(0, 20)
    const fr = sets[1].windows.slice(0, 20)
    const file = path.join(work, 'list-two.tsv')
    fs.writeFileSync(file, en.flatMap((w, i) => (fr[i] ? [w, fr[i]] : [w])).map((w) => `${w.id.includes('-en') ? 'en' : 'fr'}\t${path.join(work, 'audio', 'pad', w.id)}\t0`).join('\n'))
    const all = String(spawnSync(exe, ['two', tiny.en, tiny.fr, tiny.vad, String(appThreads), file], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 600_000 }).stdout).split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l))
    const items = all.filter((o) => o.id)
    result.two = {
      memory: all.filter((o) => o.stage || o.end).map((o) => ({ stage: o.stage || 'after switching', wsMB: mb(o.ws), peakMB: mb(o.peak), privateMB: mb(o.private) })),
      windows: items.length,
      meanNewMs: items.reduce((a, i) => a + i.new_ms, 0) / items.length,
      meanWindowMs: items.reduce((a, i) => a + i.ms, 0) / items.length
    }
    log('two', JSON.stringify(result.two))
  }

  // ---- damaged files
  result.damaged = []
  for (const [kind, good] of [['asr', tiny.en], ['vad', tiny.vad], ['lid', tiny.lid]]) {
    const bytes = fs.readFileSync(good)
    const rnd = random(9)
    const junk = Buffer.from(Uint8Array.from({ length: 1 << 20 }, () => Math.floor(rnd() * 256)))
    for (const [how, content] of [['empty', Buffer.alloc(0)], ['cut in half', bytes.subarray(0, bytes.length >> 1)], ['last byte missing', bytes.subarray(0, -1)], ['random bytes', junk], ['good start, then random', Buffer.concat([bytes.subarray(0, 4096), junk])]]) {
      const bad = path.join(work, `bad-${kind}`)
      fs.writeFileSync(bad, content)
      const run = spawnSync(exe, ['damaged', kind, bad, tiny.en, tiny.vad], { encoding: 'utf8', timeout: 120_000 })
      result.damaged.push({ file: kind, how, status: run.status, said: String(run.stdout).trim().slice(0, 200), stderr: String(run.stderr).trim().slice(0, 300) })
    }
  }
  log('damaged', JSON.stringify(result.damaged))
  save()
  if (result.rows.some((row) => row.failed)) process.exit(1)
}
if (process.argv[2]) child(process.argv[2], process.argv[3]).catch((e) => { console.error(e); process.exit(1) })
else main().catch((e) => { console.error(e); process.exit(1) })
