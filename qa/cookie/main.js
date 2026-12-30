// One thing at a time that could reach the key store: does macOS ask, and does the program stand still meanwhile?
const { app, net, session, BrowserWindow } = require('electron')
const what = (process.argv.find((a) => a.startsWith('--what=')) || '--what=idle').slice(7)
app.setPath('userData', process.env.COOKIE_DIR)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let last = Date.now(), gap = 0
setInterval(() => { const n = Date.now(); gap = Math.max(gap, n - last - 100); last = n }, 100)
const request = (o) => new Promise((ok, no) => { const q = net.request({ url: 'https://huggingface.co/', redirect: 'manual', cache: 'no-store', ...o }); q.on('response', (r) => { r.on('data', () => {}); r.on('end', () => ok(`${r.statusCode} cookies set: ${(r.headers['set-cookie'] || []).length}`)) }); q.on('redirect', (s) => { q.abort(); ok(`redirect ${s}`) }); q.on('error', no); q.end() })
const jobs = {
  idle: async () => 'nothing',
  window: async () => { const w = new BrowserWindow({ width: 300, height: 200 }); await w.loadURL('data:text/html,<p>local</p>'); return 'window' },
  cookie: async () => { await session.defaultSession.cookies.set({ url: 'https://example.com', name: 'a', value: 'b', expirationDate: Date.now() / 1000 + 9e6 }); await session.defaultSession.cookies.flushStore(); return 'cookie kept' },
  fetch: async () => `${(await net.fetch('https://github.com/')).status}`,
  'fetch-omit': async () => `${(await net.fetch('https://github.com/', { credentials: 'omit' })).status}`,
  request: () => request({}),
  'request-omit': () => request({ credentials: 'omit' })
}
app.whenReady().then(async () => {
  await sleep(1500); const t0 = Date.now(); let r
  try { r = await jobs[what]() } catch (e) { r = String(e).slice(0, 120) }
  const ms = Date.now() - t0; await sleep(3500)
  console.log(`RESULT ${what}: ${r} after ${ms} ms, longest standstill ${gap} ms`); app.exit(0)
})
