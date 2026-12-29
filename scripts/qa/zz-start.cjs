// Throwaway, never merged: notes one start of the packaged app from inside. Loaded before the app's own first line.
const file = process.env.METIS_QA_START_LOG
if (file) {
  const { app } = require('electron')
  const cp = require('node:child_process')
  const { readFile } = require('node:fs/promises')
  const { writeFileSync } = require('node:fs')
  const path = require('node:path')
  const { promisify } = require('node:util')
  const spawned = Number(process.env.METIS_QA_SPAWNED)
  const mode = process.env.METIS_QA_START_MODE
  const rows = []
  const stops = []
  const note = (what, more) => rows.push({ ms: Date.now() - spawned, what, ...more })
  note('first line')

  const question = (command, args) =>
    /powershell/i.test(String(command)) && Array.isArray(args) && args.includes('-EncodedCommand')
  for (const name of ['execFileSync', 'spawnSync']) {
    const real = cp[name]
    cp[name] = function (command, args, ...rest) {
      const began = Date.now()
      try {
        return real.call(this, command, args, ...rest)
      } finally {
        note('waited for a program', {
          program: path.basename(String(command)),
          policy: question(command, args),
          took: Date.now() - began
        })
      }
    }
  }
  const execFile = cp.execFile
  cp.execFile = function (command, args, options, done) {
    if (!question(command, args) || typeof done !== 'function') return execFile.apply(this, arguments)
    const began = Date.now()
    note('policy asked beside')
    return execFile.call(this, command, args, options, (error, ...rest) => {
      note('policy answered beside', { took: Date.now() - began, failed: error ? String(error.message).slice(0, 160) : null })
      done(error, ...rest)
    })
  }
  cp.execFile[promisify.custom] = execFile[promisify.custom]
  require('node:module').syncBuiltinESMExports()

  // The loading of the app's code ends with the first turn of the event loop, so it counts as the first stop.
  let last = Date.now()
  const beat = () => {
    const now = Date.now()
    if (now - last > 60) stops.push({ until: now - spawned, ms: now - last })
    last = now
    setTimeout(beat, 10)
  }
  setImmediate(beat)

  let finished = false
  const finish = (how) => {
    if (finished) return
    finished = true
    note(how)
    writeFileSync(file, JSON.stringify({ rows, stops }))
    app.exit(0)
  }
  setTimeout(() => finish('gave up'), Number(process.env.METIS_QA_START_LIMIT || 45_000))
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const main = async (contents) => {
    const run = (code) => contents.executeJavaScript(code)
    while (!(await run('!!window.toto && document.querySelector("#root")?.childElementCount > 0').catch(() => false)))
      await pause(20)
    note('usable')
    if (mode === 'prepare') {
      const saved = await run('window.toto.setSettings({ onboardingDone: true }).then((s) => s.onboardingDone)').catch(String)
      note('prepared', { saved })
      const key = path.join(app.getPath('userData'), 'Local State')
      while (!(await readFile(key, 'utf8').catch(() => '')).includes('"encrypted_key"')) await pause(250)
      note('key saved')
      await pause(3000)
      return finish('done')
    }
    if (mode === 'stay') return note('stays')
    await pause(1500)
    note('state', {
      auth: await run('window.toto.authStatus()').catch(String),
      text: await run('document.body.innerText.slice(0, 240)').catch(String)
    })
    finish('done')
  }
  app.once('ready', () => note('ready'))
  let started = false
  app.on('browser-window-created', (_event, window) => {
    note('window made')
    window.once('show', () => note('window shown', { page: path.basename(window.webContents.getURL().split('?')[0]) }))
    window.webContents.once('did-finish-load', () => {
      const page = path.basename(window.webContents.getURL().split(/[?#]/)[0])
      note('page loaded', { page })
      if (page !== 'index.html' || started) return
      started = true
      main(window.webContents).catch((error) => finish(`failed: ${error.message}`))
    })
  })
}
