// Throwaway experiment, not for merge. Two sound threads that tidy their memory, as in a meeting; how long is each one held?
const { app, BrowserWindow, contentTracing } = require('electron')
const { readFileSync, writeFileSync, unlinkSync } = require('node:fs')
const c = JSON.parse(process.env.SPIN_CASE)
app.commandLine.appendSwitch('js-flags', `--expose-gc ${c.js ?? ''}`.trim())
if (c.off) app.commandLine.appendSwitch('disable-features', c.off)
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
app.commandLine.appendSwitch('mute-audio')
const worklet = `registerProcessor('spin', class extends AudioWorkletProcessor {
  constructor(o) { super(); this.every = o.processorOptions.every; this.last = 0; this.steps = 0; this.gcs = 0; this.long = []; this.sent = 0
    this.next = Date.now() + 2000 + this.every * Math.random(); this.keep = []; for (let i = 0; i < 6000; i++) this.keep.push({ a: i, b: [i, i + 1, i + 2] }) }
  process() {
    const t = Date.now(); if (this.last && t - this.last >= 50) this.long.push(['gap', this.last, t - this.last]); this.steps++
    const g = []; for (let i = 0; i < 30; i++) g.push({ x: i, y: new Float32Array(8) }); this.junk = g
    if ((this.steps & 63) === 0) { this.keep.splice(0, 100); for (let i = 0; i < 100; i++) this.keep.push({ a: i, b: [i, i + 1, i + 2] }) }
    let end = Date.now()
    if (this.every && end >= this.next && typeof gc === 'function') { gc(); const b = Date.now(); this.gcs++; if (b - end >= 15) this.long.push(['clean-up', end, b - end]); this.next = b + this.every * (0.5 + Math.random()); end = b }
    this.last = end; if (t - this.sent > 500) { this.sent = t; this.port.postMessage({ steps: this.steps, gcs: this.gcs, long: this.long }); this.long = [] }
    return true
  }
})`
const page = `<!doctype html><body>spin<script>
const r = window.result = { sides: [{ steps: 0, gcs: 0, long: [] }, { steps: 0, gcs: 0, long: [] }], frames: [], timers: [] }
let f = 0, m = 0; const frame = () => { const t = Date.now(); if (f && t - f >= 100) r.frames.push([f, t - f]); f = t; requestAnimationFrame(frame) }; frame()
setInterval(() => { const t = Date.now(); if (m && t - m >= 150) r.timers.push([m, t - m]); m = t }, 50)
window.begin = async (every) => { for (const s of r.sides) { const c = new AudioContext({ sampleRate: 16000 }); await c.audioWorklet.addModule(URL.createObjectURL(new Blob([${JSON.stringify(worklet)}], { type: 'text/javascript' })))
  const src = c.createConstantSource(); src.start(); const n = new AudioWorkletNode(c, 'spin', { processorOptions: { every } }); n.port.onmessage = (e) => { s.steps = e.data.steps; s.gcs = e.data.gcs; s.long.push(...e.data.long) }; src.connect(n); n.connect(c.destination); await c.resume(); s.state = c.state } return r.sides.map((s) => s.state).join() }
</script>`
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms))
app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 500, height: 300, show: process.platform === 'win32', webPreferences: { backgroundThrottling: false } })
  const file = process.env.SPIN_OUT + '.html'; writeFileSync(file, page); await w.loadFile(file)
  const out = { state: await w.webContents.executeJavaScript(`window.begin(${c.every})`) }
  if (c.trace) await contentTracing.startRecording({ included_categories: ['disabled-by-default-v8.gc', 'v8.gc', 'devtools.timeline', '__metadata'], excluded_categories: ['*'] })
  await sleep(c.seconds * 1000)
  if (c.trace) {
    const kept = await contentTracing.stopRecording(); const ev = JSON.parse(readFileSync(kept, 'utf8')).traceEvents; unlinkSync(kept)
    const names = new Map(ev.filter((e) => e.name === 'thread_name').map((e) => [`${e.pid}:${e.tid}`, e.args.name])); const pid = w.webContents.getOSProcessId()
    const own = ev.filter((e) => e.ph === 'X' && e.pid === pid && e.dur); const name = (e) => names.get(`${e.pid}:${e.tid}`) ?? '?'
    const sound = own.filter((e) => /AudioWorklet/.test(name(e))); const tops = sound.filter((e) => /^(MajorGC|MinorGC)$|V8\.GC(Finalize|Compactor|Scavenger)/.test(e.name)).sort((a, b) => b.dur - a.dur)
    const seen = []; out.trace = []
    for (const top of tops) { if (seen.some((s) => s.tid === top.tid && top.ts < s.ts + s.dur && s.ts < top.ts + top.dur)) continue; seen.push(top); if (seen.length > 3) break
      const during = (e) => e.ts < top.ts + top.dur && top.ts < e.ts + e.dur; const row = (e) => `${e.name} ${(e.dur / 1000).toFixed(1)} ms, worked ${((e.tdur ?? 0) / 1000).toFixed(1)}, from ${((e.ts - top.ts) / 1000).toFixed(1)}`
      out.trace.push({ held: row(top), inside: sound.filter((e) => e.tid === top.tid && e !== top && during(e) && e.dur > top.dur * 0.2).sort((a, b) => b.dur - a.dur).slice(0, 6).map(row), others: own.filter((e) => e.tid !== top.tid && during(e) && e.dur > Math.min(5000, top.dur * 0.2)).sort((a, b) => b.dur - a.dur).slice(0, 6).map((e) => `[${name(e)} ${e.tid}] ${row(e)}`) }) }
    out.sound = sound.length
  }
  await sleep(700); Object.assign(out, await w.webContents.executeJavaScript('window.result')); writeFileSync(process.env.SPIN_OUT, JSON.stringify(out)); app.exit(0)
}).catch((e) => { writeFileSync(process.env.SPIN_OUT + '.error.txt', String(e.stack ?? e)); app.exit(1) })
