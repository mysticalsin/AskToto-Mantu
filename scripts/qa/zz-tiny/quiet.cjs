// Throwaway: from which level on the app loses speech, and at which step.
const { spawnSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const zlib = require('node:zlib')
const { pathToFileURL } = require('node:url')

const root = path.resolve(__dirname, '..', '..', '..')
const out = path.join(root, 'out-bench')
const work = path.join(os.tmpdir(), 'quiet-bench')
let PART = process.env.PART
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
      if (attempt === 5) throw new Error(`${url}: ${error.message}`)
      await new Promise((done) => setTimeout(done, attempt * 10_000))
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

// ---------------------------------------------------------------- the app's own window cutting
function worklet(bundle, source) {
  const WHISPER_WORKLET_SRC = source || require(bundle('src/renderer/src/lib/whisper-worklet-src.ts', 'worklet')).WHISPER_WORKLET_SRC
  let Processor
  const messages = []
  class Base { constructor() { this.port = { onmessage: null, postMessage: (m) => messages.push(m) } } }
  new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', WHISPER_WORKLET_SRC)(Base, (_n, c) => (Processor = c), SR)
  return (audio) => {
    messages.length = 0
    const node = new Processor({ processorOptions: { spool: true, skipPartials: false, sourceSampleRate: SR } })
    // What the worklet's own gate refused at the end of a turn, roughly where, and how loud it was.
    const refused = []
    let fed = 0
    const keepable = node.keepable
    const emit = node.emit
    node.emit = function () {
      const n = this.fill
      node.keepable = function (m) {
        const kept = keepable.call(this, m)
        if (!kept && m > SR / 4) refused.push({ start: fed - m, end: fed, rms: rms(this.buf, 0, m) })
        return kept
      }
      emit.call(this)
      node.keepable = keepable
      return n
    }
    for (let at = 0; at < audio.length; at += 128) { fed = at + 128; node.process([[audio.subarray(at, at + 128)]]) }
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
    return { finals, refused, heard }
  }
}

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


const db = (level) => 10 ** (level / 20)
const rms = (x, a = 0, b = x.length) => { let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; return Math.sqrt(s / Math.max(1, b - a)) }
const dbfs = (v) => Math.round(200 * Math.log10(Math.max(v, 1e-9))) / 10

/** Active speech level: RMS over the 20 ms frames within 30 dB of the loudest one; and where speech starts and ends. */
function active(x) {
  const F = 320
  const levels = []
  for (let s = 0; s + F <= x.length; s += F) levels.push(rms(x, s, s + F))
  const top = Math.max(...levels)
  const on = levels.map((v) => v > top * 0.0316)
  let sum = 0
  let n = 0
  levels.forEach((v, i) => { if (on[i]) { sum += v * v; n++ } })
  return { level: Math.sqrt(sum / n), from: on.indexOf(true) * F, to: (on.lastIndexOf(true) + 1) * F }
}

async function utterances(code) {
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
    const [id, file, raw] = line.split('\t')
    if (seen.has(id) || !found.has(file)) continue
    seen.add(id)
    rows.push({ file: found.get(file), text: raw })
  }
  const r = random(code === 'en_us' ? 301 : 302)
  for (let i = rows.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [rows[i], rows[j]] = [rows[j], rows[i]] }
  const picked = []
  for (const u of rows) {
    const samples = readWav(u.file)
    const a = active(samples)
    // Only recordings that were loud enough as recorded, so that scaling does not scale up their own noise.
    if (dbfs(a.level) < -32 || samples.length > 15 * SR) continue
    picked.push({ text: u.text, samples, ...a })
    if (picked.length === 16) return picked
  }
  throw new Error('not enough utterances')
}

function pink(n, seed) {
  const r = random(seed)
  const out = new Float32Array(n)
  let a = 0, b = 0, c = 0
  for (let i = 0; i < n; i++) {
    const w = r() * 2 - 1
    a = 0.99765 * a + w * 0.099046
    b = 0.963 * b + w * 0.2965164
    c = 0.57 * c + w * 1.0526913
    out[i] = a + b + c + w * 0.1848
  }
  return out
}
function hum(n, seed) {
  const r = random(seed)
  return Float32Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * 120 * i) / SR) + 0.5 * Math.sin((2 * Math.PI * 240 * i) / SR) + 0.3 * (r() * 2 - 1))
}
const atLevel = (x, level) => { const g = db(level) / rms(x); return x.map((v) => v * g) }
const add = (x, y) => x.map((v, i) => Math.max(-1, Math.min(1, v + y[i])))

/** Utterances at the levels given (one per utterance), 1.2 s apart after 2 s of lead-in, with or without room noise. */
function track(list, levels, noiseLevel, gapSeconds = 1.2) {
  const parts = [new Float32Array(2 * SR)]
  let at = 2 * SR
  const spans = list.map((u, i) => {
    const g = db(levels[i]) / u.level
    const s = u.samples.map((v) => Math.max(-1, Math.min(1, v * g)))
    const span = { start: at + u.from, end: at + u.to, text: u.text, level: levels[i] }
    const gap = new Float32Array(Math.round(gapSeconds * SR))
    parts.push(s, gap)
    at += s.length + gap.length
    return span
  })
  let audio = concat(parts)
  if (noiseLevel !== null) audio = add(audio, atLevel(pink(audio.length, 5), noiseLevel))
  return { audio, spans }
}

function conditions(sets) {
  const out = []
  const levels = { L1: [-20, -30], L2: [-36, -42], L3: [-48, -54] }[PART]
  const mixed = { M1: [-36, -42], M2: [-48, -54], M3: [-42, -48] }[PART]
  for (const lang of ['en', 'fr']) {
    const list = sets[lang]
    for (const noisy of [false, true]) {
      for (const L of levels || []) out.push({ name: `${L} ${noisy ? 'noise' : 'clean'} ${lang}`, lang, ...track(list, list.map(() => L), noisy ? L - 20 : null) })
      // A normal voice and a quiet one in turn, as two people on one call.
      for (const L of mixed || []) out.push({ name: `mixed -20/${L} ${noisy ? 'noise' : 'clean'} ${lang}`, lang, ...track(list, list.map((_, i) => (i % 2 ? L : -20)), noisy ? L - 20 : null, PART === 'M3' ? 0.5 : 1.2) })
    }
  }
  if (PART === 'N') {
    const quiet = []
    const n = 120 * SR
    quiet.push({ name: 'digital silence', audio: new Float32Array(n) })
    for (const L of [-40, -50, -56, -62, -68, -74]) {
      quiet.push({ name: `room noise ${L}`, audio: atLevel(pink(n, 11), L) })
      quiet.push({ name: `hum ${L}`, audio: atLevel(hum(n, 12), L) })
    }
    for (const c of quiet) out.push({ ...c, lang: 'en', spans: [], noiseFrom: 0 })
    // Speech first, so that the gain is where a call leaves it, then only the room.
    for (const speech of [-20, -42]) {
      for (const L of [speech - 20, speech - 30]) {
        const t = track(sets.en.slice(0, 4), [speech, speech, speech, speech], L)
        const room = atLevel(pink(n, 13), L)
        out.push({ name: `room noise ${L} after speech ${speech}`, lang: 'en', audio: concat([t.audio, room]), spans: t.spans, noiseFrom: t.audio.length })
      }
    }
  }
  // Sounds that are no speech but come and go, as they do in a room, alone and after somebody has spoken.
  if (PART === 'S') {
    for (const [kind, make] of Object.entries(sounds)) {
      for (const level of [-35, -45, -55]) {
        const room = make(120 * SR, level)
        out.push({ name: `${kind} ${level} alone`, lang: 'en', audio: room, spans: [], noiseFrom: 0 })
        for (const speech of [-20, -42]) {
          const t = track(sets.en.slice(0, 4), [speech, speech, speech, speech], null)
          out.push({ name: `${kind} ${level} after speech ${speech}`, lang: 'en', audio: concat([t.audio, room]), spans: t.spans, noiseFrom: t.audio.length })
        }
      }
    }
  }
  return out
}

/** A burst every few seconds in digital silence, its peak envelope at the level given. */
function bursts(n, level, seconds, every, seed, wave) {
  const r = random(seed)
  const out = new Float32Array(n)
  for (let at = SR; at + SR < n; at += Math.round((every * (0.6 + 0.8 * r())) * SR)) {
    const len = Math.round(seconds * (0.7 + 0.6 * r()) * SR)
    const part = atLevel(wave(len, r), level)
    for (let i = 0; i < len && at + i < n; i++) out[at + i] = Math.max(-1, Math.min(1, part[i]))
  }
  return out
}
const hann = (i, len) => Math.sin((Math.PI * i) / len) ** 2
const sounds = {
  breath: (n, level) => bursts(n, level, 0.6, 3, 21, (len, r) => { let v = 0; return Float32Array.from({ length: len }, (_, i) => { v += 0.25 * (r() * 2 - 1 - v); return v * hann(i, len) }) }),
  rustle: (n, level) => bursts(n, level, 0.8, 4, 22, (len, r) => { let g = 0; return Float32Array.from({ length: len }, (_, i) => { if (i % 640 === 0) g = r() ** 2; return (r() * 2 - 1) * g }) }),
  typing: (n, level) => bursts(n, level, 0.012, 0.25, 23, (len, r) => Float32Array.from({ length: len }, (_, i) => (r() * 2 - 1) * Math.exp((-6 * i) / len))),
  knock: (n, level) => bursts(n, level, 0.15, 2.5, 24, (len) => Float32Array.from({ length: len }, (_, i) => Math.sin((2 * Math.PI * 180 * i) / SR) * Math.exp((-7 * i) / len))),
  'fan switching on': (n, level) => { const x = atLevel(pink(n, 25), level); for (let i = 0; i < n; i++) if (Math.floor(i / (10 * SR)) % 2 === 0) x[i] = 0; return x }
}

async function variants() {
  fs.mkdirSync(work, { recursive: true }); fs.mkdirSync(out, { recursive: true })
  const bundle = (entry, name) => { const file = path.join(work, `${name}.cjs`); require(path.join(root, 'node_modules', 'esbuild')).buildSync({ entryPoints: [path.join(root, entry)], bundle: true, platform: 'node', format: 'cjs', outfile: file, alias: { '@shared': path.join(root, 'src/shared') }, logLevel: 'error' }); return file }
  const sets = { en: await utterances('en_us'), fr: await utterances('fr_fr') }
  const src = require(bundle('src/renderer/src/lib/whisper-worklet-src.ts', 'w')).WHISPER_WORKLET_SRC
  const patch = (t, q) => {
    const x = src.replace(/const TURN_FRAMES = \d+/, `const TURN_FRAMES = ${t}`).replace(/const QUIETER = \d+/, `const QUIETER = ${q}`)
    if (!x.includes(`const TURN_FRAMES = ${t}`) || !x.includes(`const QUIETER = ${q}`)) throw new Error('patch failed')
    return x
  }
  const all = []
  for (const part of ['L1', 'L2', 'L3', 'M1', 'M2', 'M3', 'S', 'N']) { PART = part; for (const c of conditions(sets)) all.push({ part, ...c }) }
  const list = [['old', 40, 1e12], ['t40q8', 40, 8], ['t40q25', 40, 25], ['t40q40', 40, 40], ['t100q8', 100, 8], ['t100q25', 100, 25], ['t100q40', 100, 40], ['t150q25', 150, 25]]
  const old = []
  const overlap = (a, b, c, d) => Math.max(0, Math.min(b, d) - Math.max(a, c))
  for (const [name, t, q] of list) {
    const cut = worklet(bundle, patch(t, q))
    const sum = { steadyWindowsChanged: {}, handed: {}, noise: {}, loud: 0, loudChanged: 0 }
    all.forEach((c, k) => {
      const { finals, heard } = cut(c.audio)
      const sig = finals.map((w) => `${w.start}:${w.audio.length}`).join(',')
      if (name === 'old') old[k] = { sig, heard }
      if (/^L/.test(c.part)) sum.steadyWindowsChanged[c.name] = sig === old[k].sig ? (heard.some((v, i) => Math.abs(v - old[k].heard[i]) > 1e-3) ? 'gain' : 0) : 'cut'
      if (/^M/.test(c.part)) {
        const low = Math.min(...c.spans.map((u) => u.level))
        const g = (sum.handed[low] ||= [0, 0])
        for (const u of c.spans) if (u.level === low) { g[0] += finals.reduce((s, w) => s + overlap(w.start, w.start + w.audio.length, u.start, u.end), 0) / (u.end - u.start) >= 0.5; g[1]++ }
      }
      if (c.noiseFrom !== undefined) sum.noise[c.name] = finals.filter((w) => w.start >= c.noiseFrom).length
    })
    const st = Object.values(sum.steadyWindowsChanged)
    console.log(name, 'steady: cut changed', st.filter((v) => v === 'cut').length, 'gain only', st.filter((v) => v === 'gain').length, 'of', st.length, '| quiet voice handed on', JSON.stringify(sum.handed), '| noise windows', Object.values(sum.noise).reduce((a, b) => a + b, 0))
  }
}
async function main() {
  fs.mkdirSync(work, { recursive: true })
  fs.mkdirSync(out, { recursive: true })
  const exe = path.join(__dirname, 'rust', 'target', 'release', 'zz-tiny.exe')
  const bundle = (entry, name) => {
    const file = path.join(work, `${name}.cjs`)
    require(path.join(root, 'node_modules', 'esbuild')).buildSync({ entryPoints: [path.join(root, entry)], bundle: true, platform: 'node', format: 'cjs', outfile: file, external: ['sherpa-onnx-node', 'electron', '*.node'], alias: { '@shared': path.join(root, 'src/shared') }, logLevel: 'error' })
    return file
  }
  const { normaliseWords, scoreTranscript } = await mjs('scripts/qa/weak-pc/speech.mjs')
  const { isSilentChunk } = require(bundle('src/main/silence-gate.ts', 'gate'))

  const tinyBase = 'https://huggingface.co/TelegramMessenger/TinyASR/resolve/0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239/models'
  const tiny = {}
  for (const [key, file, sha] of [
    ['en', 'en-es-it-pt.tzf.gz', '7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20'],
    ['fr', 'fr-de.tzf.gz', 'bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226'],
    ['vad', 'silero_vad.onnx.gz', '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13']
  ]) {
    const gz = await download(`${tinyBase}/${file}`, path.join(work, 'tiny', file), sha)
    tiny[key] = gz.slice(0, -3)
    fs.writeFileSync(tiny[key], zlib.gunzipSync(fs.readFileSync(gz)))
  }
  bundle('src/main/parakeet-asr-host.ts', 'host')
  {
    const mod = require(bundle('src/shared/whisper-device-tier.ts', 'wtier'))
    const spec = Object.values(mod).flatMap((v) => (v && typeof v === 'object' ? Object.values(v) : [])).find((s) => s && s.encoderFile === 'base-encoder.int8.onnx')
    const dir = path.join(work, 'whisper')
    for (const f of spec.files) await download(`https://huggingface.co/${spec.repo}/resolve/${spec.revision}/${f.filename}`, path.join(dir, f.filename), f.sha256)
    const tokens = spec.tokensFile || spec.files.find((f) => f.filename.endsWith('.txt')).filename
    fs.writeFileSync(path.join(work, 'files-whisper.json'), JSON.stringify({ kind: 'whisper', encoder: path.join(dir, spec.encoderFile), decoder: path.join(dir, spec.decoderFile), tokens: path.join(dir, tokens) }))
    const { parakeetPlan } = await mjs('scripts/lib/asr-pins.mjs')
    for (const f of parakeetPlan().filter((f) => !f.dest.endsWith('.wav'))) await download(f.url, path.join(work, 'parakeet', path.basename(f.dest)), f.sha256)
    const at = (n) => path.join(work, 'parakeet', n)
    fs.writeFileSync(path.join(work, 'files-parakeet.json'), JSON.stringify({ encoder: at('encoder.int8.onnx'), decoder: at('decoder.int8.onnx'), joiner: at('joiner.int8.onnx'), tokens: at('tokens.txt') }))
  }
  log('models ready')
  const sets = { en: await utterances('en_us'), fr: await utterances('fr_fr') }
  const cut = worklet(bundle)
  const overlap = (a, b, c, d) => Math.max(0, Math.min(b, d) - Math.max(a, c))
  const list = conditions(sets)
  const lines = { en: [], fr: [] }
  for (const c of list) {
    const { finals, refused, heard } = cut(c.audio)
    c.windows = finals.map((w, i) => ({ id: `${c.name}#${i}`, start: w.start, end: w.start + w.audio.length, gated: isSilentChunk(w.audio), rms: rms(w.audio), audio: w.audio }))
    for (const u of c.spans) {
      u.covered = c.windows.reduce((s, w) => s + overlap(w.start, w.end, u.start, u.end), 0) / (u.end - u.start)
      u.in = dbfs(rms(c.audio, u.start, u.end))
      u.atModel = dbfs(rms(heard, u.start, Math.min(heard.length, u.end)))
      const first = c.windows.find((w) => w.end > u.start)
      u.headLostSeconds = first ? Math.max(0, Math.round(((first.start - u.start) / SR) * 10) / 10) : null
      if (u.covered < 0.5) {
        const near = refused.filter((f) => overlap(f.start, f.end, u.start, u.end) > (u.end - u.start) * 0.3)
        u.why = near.length ? (near.some((f) => f.rms >= 0.005) ? 'window refused by the speech or voice test' : 'window below the 0.005 level floor') : 'voice detector did not open'
      }
    }
    for (const w of c.windows) {
      if (w.gated) continue
      const file = path.join(work, 'audio', `${lines[c.lang].length}-${c.lang}.f32`)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, Buffer.from(w.audio.buffer, w.audio.byteOffset, w.audio.byteLength))
      lines[c.lang].push(`${w.id}\t${file}\t0`)
    }
    log(c.name, `windows ${c.windows.length} gated ${c.windows.filter((w) => w.gated).length}`, c.spans.length ? `handed on ${c.spans.filter((u) => u.covered >= 0.5).length}/${c.spans.length}` : '')
  }

  const parse = (run) => {
    const all = String(run.stdout || '').split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l))
    if (!all.some((o) => o.end)) throw new Error(`engine failed: status ${run.status} ${String(run.stderr).slice(-600)}`)
    return all.filter((o) => o.id !== undefined)
  }
  const spawn = (file, args) => parse(spawnSync(file, args, { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 20 * 60_000 }))
  const texts = {}
  for (const engine of ['tiny', 'whisper', 'parakeet']) {
    const got = new Map()
    for (const lang of ['en', 'fr']) {
      if (!lines[lang].length) continue
      const file = path.join(work, `list-${engine}-${lang}.tsv`)
      fs.writeFileSync(file, lines[lang].join('\n'))
      const items = engine === 'tiny' ? spawn(exe, ['run', 'file4', tiny[lang], tiny.vad, lang, '1', file]) : spawn(process.execPath, [__filename, engine, lang])
      for (const i of items) got.set(i.id, i.text)
    }
    texts[engine] = got
    log(engine, 'done')
  }

  const result = { part: PART, conditions: [] }
  for (const c of list) {
    const row = { name: c.name, windows: c.windows.length, gated: c.windows.filter((w) => w.gated).length, faint: c.windows.filter((w) => w.rms < 0.01).length, engines: {} }
    if (c.noiseFrom !== undefined) {
      const inNoise = c.windows.filter((w) => w.start >= c.noiseFrom)
      row.noiseSeconds = (c.audio.length - c.noiseFrom) / SR
      row.noiseWindows = inNoise.length
      for (const [engine, got] of Object.entries(texts)) {
        const said = inNoise.map((w) => got.get(w.id)).filter(Boolean)
        row.engines[engine] = { windowsWithText: said.length, texts: [...new Set(said)].slice(0, 6) }
      }
    } else {
      row.utterances = c.spans.map((u) => ({ level: u.level, in: u.in, atModel: u.atModel, covered: Math.round(u.covered * 100) / 100, headLost: u.headLostSeconds, why: u.why }))
      // Each window belongs to the utterance it overlaps most.
      const owner = c.windows.map((w) => c.spans.map((u) => overlap(w.start, w.end, u.start, u.end)).reduce((best, v, i, all) => (v > (all[best] ?? 0) ? i : best), -1))
      for (const [engine, got] of Object.entries(texts)) {
        const hyp = c.windows.map((w) => got.get(w.id) || '').join(' ')
        const ref = c.spans.map((u) => u.text).join(' ')
        const groups = {}
        c.spans.forEach((u, i) => {
          const mine = c.windows.filter((_, k) => owner[k] === i).map((w) => got.get(w.id) || '').join(' ')
          const s = errorsOf(normaliseWords, u.text, mine)
          const g = (groups[u.level] ||= { errors: 0, words: 0, emptyUtterances: 0, utterances: 0 })
          g.errors += s.errors; g.words += s.words; g.utterances++
          if (!mine.trim()) g.emptyUtterances++
        })
        row.engines[engine] = { ...errorsOf(normaliseWords, ref, hyp), wordsLost: scoreTranscript(ref, hyp).wordsLost, emptyWindows: c.windows.filter((w) => !got.get(w.id)).length, groups, sample: hyp.slice(0, 300) }
      }
    }
    result.conditions.push(row)
    log(row.name, JSON.stringify(Object.fromEntries(Object.entries(row.engines).map(([e, v]) => [e, v.words ? `${((100 * v.errors) / v.words).toFixed(1)}% lost ${v.wordsLost}` : `${v.windowsWithText}/${row.noiseWindows} ${JSON.stringify(v.texts.slice(0, 2))}`]))))
  }
  fs.writeFileSync(path.join(out, `quiet-${PART}.json`), JSON.stringify(result))
}
if (process.argv[2]) child(process.argv[2], process.argv[3]).catch((e) => { console.error(e); process.exit(1) })
else (PART === 'V' ? variants() : main()).catch((e) => { console.error(e); process.exit(1) })
