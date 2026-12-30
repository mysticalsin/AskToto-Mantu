const { app, safeStorage } = require('electron')
const { writeFileSync } = require('node:fs')
const how = process.argv.at(-1)
app.setPath('userData', process.env.SEAL_DIR)
const quick = (p) => Promise.race([p.then((x) => ({ ok: x }), (e) => ({ error: String(e) })), new Promise((r) => setTimeout(() => r({ error: 'no answer in 8 s' }), 8000))])
app.whenReady().then(async () => {
  const out = { how, name: app.getName(), electron: process.versions.electron }
  const t0 = Date.now(); out.available = safeStorage.isEncryptionAvailable(); out.ms = Date.now() - t0
  if (out.available) {
    const sealed = safeStorage.encryptString(Buffer.alloc(32, 7).toString('base64')); out.sealed = sealed.toString('hex')
    out.async = await quick(safeStorage.decryptStringAsync(sealed))
    const other = await quick(safeStorage.encryptStringAsync('another')); out.asyncSealed = other.ok ? Buffer.from(other.ok).toString('hex') : other
  }
  console.log(JSON.stringify(out)); app.exit(0)
})
