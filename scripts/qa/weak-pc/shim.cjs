// Test only. weak-pc/inject.mjs copies this into the built main folder of a throwaway CI package and requires it from
// each entry; no release is built that way. It shows main and its helpers a smaller PC (processor affinity cannot
// change os.cpus() or os.totalmem()) and times every speech window a helper decodes. It changes no security setting.
const spec = process.env.METIS_QA_WEAK_PC
if (spec) {
  const os = require('node:os')
  const { appendFileSync } = require('node:fs')
  const [cores, ramGB, freeGB] = spec.split(',').map(Number)
  const log = (row) => {
    try {
      const file = process.env.METIS_QA_WEAK_PC_LOG
      if (file) appendFileSync(file, `${JSON.stringify(row)}\n`)
    } catch {
      // A lost log line shows as a missing figure, never as a broken app.
    }
  }
  const { cpus, freemem } = os
  os.cpus = () => cpus().slice(0, cores)
  os.availableParallelism = () => cores
  os.totalmem = () => ramGB * 1024 ** 3
  os.freemem = () => Math.min(freemem(), freeGB * 1024 ** 3)
  require('node:module').syncBuiltinESMExports()
  log({ kind: 'hardware', cores: os.cpus().length, ramGB })
  try {
    const entry = require('node:path').basename(module.parent?.filename ?? 'unknown')
    require('./qa-weak-pc-profile.cjs').watch(log, entry, `${process.env.METIS_QA_WEAK_PC_LOG}.ask`)
  } catch {
    // Without it the report still has its figures, only no function names.
  }

  const port = process.parentPort
  if (port) {
    const waiting = new Map()
    let lastReply = 0
    const on = port.on.bind(port)
    const post = port.postMessage.bind(port)
    port.on = (name, listener) =>
      on(
        name,
        name !== 'message'
          ? listener
          : (event) => {
              const data = event?.data ?? event
              if (data?.type === 'transcribe' && data.pcm) {
                // 16 kHz Float32 mono.
                waiting.set(data.id, { at: performance.now(), audioMs: data.pcm.byteLength / 4 / 16 })
              }
              return listener(event)
            }
      )
    port.postMessage = (message, ...rest) => {
      const request = waiting.get(message?.id)
      if (request) {
        waiting.delete(message.id)
        const now = performance.now()
        // A window that queued behind another one is charged from when the helper became free.
        log({ kind: 'decode', audioMs: request.audioMs, busyMs: now - Math.max(request.at, lastReply) })
        lastReply = now
      }
      return post(message, ...rest)
    }
  }
}

// The long-use check (windows-long-use.mjs): a person's meetings are encrypted by default, and only this app's own
// process can use its OS key store, so the app under test encrypts the history it is given.
const { createCipheriv, randomBytes } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

/** The bytes transcripts.ts (encryptEnvelopeV2) saves for `content`, without an organisation escrow key. */
function encryptMeeting(content, safeStorage) {
  const key = randomBytes(32)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ct = Buffer.concat([cipher.update(content, 'utf8'), cipher.final()])
  const envelope = {
    v: 2,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ct: ct.toString('base64'),
    kLocal: `S:${safeStorage.encryptString(key.toString('base64')).toString('base64')}`
  }
  return Buffer.concat([Buffer.from('ATKENC2\n'), Buffer.from(JSON.stringify(envelope), 'utf8')])
}

/** Replaces each file by its envelope, under a name without the title, as the app names an encrypted meeting. A name
 *  that already carries none stays, because the caller knows its files by it. */
async function encryptFiles(files, safeStorage, sliceMs = 20) {
  const result = { count: 0 }
  let from = Date.now()
  for (const file of files) {
    try {
      const [, stamp = '', opaque] = /^(\d{4}-\d{2}-\d{2}_\d{6}-)?([0-9a-f]{12}\.md$)?/.exec(path.basename(file))
      const name = opaque ? path.basename(file) : `${stamp}${randomBytes(6).toString('hex')}.md`
      const target = path.join(path.dirname(file), name)
      // Renamed into place: the app may be listing the folder, and must not meet half an envelope.
      fs.writeFileSync(`${target}.tmp`, encryptMeeting(fs.readFileSync(file, 'utf8'), safeStorage))
      fs.renameSync(`${target}.tmp`, target)
      if (target !== file) fs.unlinkSync(file)
      result.count++
    } catch (error) {
      result.error ??= String(error?.message ?? error)
    }
    // In slices: the app must stay usable while 2,000 files are done.
    if (Date.now() - from >= sliceMs) {
      await new Promise((resolve) => setTimeout(resolve, 5))
      from = Date.now()
    }
  }
  return result
}
module.exports = { encryptMeeting, encryptFiles }

/** Takes <dir>/encrypt.json { files } when it appears and answers in encrypt.done.json { count, error? }. */
function watchForEncryption(dir, safeStorage) {
  const request = path.join(dir, 'encrypt.json')
  const done = path.join(dir, 'encrypt.done.json')
  let busy = false
  setInterval(async () => {
    if (busy) return
    let files
    try {
      files = JSON.parse(fs.readFileSync(request, 'utf8')).files
    } catch {
      return // not there, or still being written
    }
    busy = true
    try {
      let result
      try {
        fs.rmSync(done, { force: true })
        fs.unlinkSync(request)
        result = await encryptFiles(files, safeStorage)
      } catch (error) {
        result = { count: 0, error: String(error?.message ?? error) }
      }
      fs.writeFileSync(`${done}.tmp`, JSON.stringify(result))
      fs.renameSync(`${done}.tmp`, done)
    } finally {
      busy = false
    }
  }, 1000).unref()
}

// The Windows walk (scripts/qa/windows-walk.mjs): nothing can press a native dialog from the outside, so each one
// is answered from <METIS_QA_WALK>/dialog.json and noted in dialogs.jsonl. Links and folders are not opened.
const walk = process.env.METIS_QA_WALK
if (walk && process.type === 'browser' && require('node:worker_threads').isMainThread) {
  const { appendFileSync, readFileSync } = require('node:fs')
  const { join } = require('node:path')
  const { app, dialog, safeStorage, shell } = require('electron')
  if (process.env.METIS_QA_STALLS) require('./qa-weak-pc-profile.cjs').recordStops(process.env.METIS_QA_STALLS)
  app.whenReady().then(() => watchForEncryption(walk, safeStorage))
  // Every helper has the same command line; only the app knows which is which (windows-long-use.mjs, processesOf).
  const names = join(walk, 'processes.json')
  setInterval(() => {
    try {
      const helpers = app.getAppMetrics().filter((metric) => metric.type === 'Utility')
      fs.writeFileSync(
        `${names}.tmp`,
        JSON.stringify(Object.fromEntries(helpers.map((m) => [m.pid, m.name || m.serviceName])))
      )
      fs.renameSync(`${names}.tmp`, names)
    } catch {
      // Being read right now: the next second writes it again.
    }
  }, 1000).unref()
  const answer = (args) => {
    // The options are the last argument: a parent window may come first.
    const { title, message, buttons = [], cancelId = 0 } = args[args.length - 1] ?? {}
    let wanted = {}
    try {
      wanted = JSON.parse(readFileSync(join(walk, 'dialog.json'), 'utf8'))
    } catch {
      // No answer given: cancel.
    }
    appendFileSync(join(walk, 'dialogs.jsonl'), `${JSON.stringify({ title, message, buttons })}\n`)
    // `press` names the buttons to choose; any other question is cancelled.
    const pressed = buttons.findIndex((label) => wanted.press?.includes(label))
    return { ...wanted, response: pressed < 0 ? cancelId : pressed }
  }
  dialog.showMessageBox = async (...args) => ({ response: answer(args).response, checkboxChecked: false })
  dialog.showMessageBoxSync = (...args) => answer(args).response
  dialog.showSaveDialog = async (...args) => {
    const { save } = answer(args)
    return { canceled: !save, filePath: save ?? '' }
  }
  dialog.showOpenDialog = async (...args) => {
    const { open } = answer(args)
    return { canceled: !open, filePaths: open ? [open] : [] }
  }
  dialog.showErrorBox = (title, message) => answer([{ title, message }])
  shell.openExternal = async () => {}
  shell.openPath = async () => ''
  shell.showItemInFolder = () => {}
  app.on('web-contents-created', (_event, contents) => contents.setAudioMuted(true))
}

if (process.type === 'browser' && require('node:worker_threads').isMainThread) {
// METIS_QA_SAME_TIMES: every file reports its modified time as its change time, as a file on NTFS does that was renamed right after it was written.
if (process.env.METIS_QA_SAME_TIMES) {
  const fs = require('node:fs')
  const same = (st) => { if (st && typeof st.mtimeMs === 'number' && st.isFile?.()) { st.ctimeMs = st.mtimeMs; st.ctime = st.mtime } return st }
  for (const n of ['stat', 'lstat']) {
    const real = fs.promises[n]
    fs.promises[n] = async function (...a) { return same(await real.apply(this, a)) }
    const sync = fs[`${n}Sync`]
    fs[`${n}Sync`] = function (...a) { return same(sync.apply(this, a)) }
  }
  require('node:module').syncBuiltinESMExports()
}

// Test only: writes one line per file call and per answered window call, when METIS_QA_TRACE names a file.
const out = process.env.METIS_QA_TRACE
if (out) {
  const fs = require('node:fs')
  const { performance } = require('node:perf_hooks')
  // Its own lines go out through the untouched functions: a slowed disk must not slow the tool itself.
  const plain = fs.writeSync
  const fd = fs.openSync(out, 'a')
  const write = (text) => plain.call(fs, fd, text)
  let lines = []
  const base = performance.timeOrigin
  const least = Number(process.env.METIS_QA_TRACE_MIN) || 0
  const note = (kind, name, path, at, ms) => {
    if (ms < least) return
    lines.push(`${(base + at).toFixed(1)}\t${kind}\t${name}\t${ms.toFixed(2)}\t${String(path ?? '').slice(-330)}`)
  }
  setInterval(() => { if (lines.length) { const l = lines; lines = []; write(l.join('\n') + '\n') } }, 500).unref()
  const who = () => {
    const keep = Error.stackTraceLimit
    Error.stackTraceLimit = 24
    const at = (new Error().stack ?? '').split('\n').slice(3)
    Error.stackTraceLimit = keep
    const own = at.map((l) => /at (?:async )?(?:Object\.|Module\.)?([^ ]+) \((.*)\)/.exec(l)?.[1] ?? 'anon').filter((n) => !/^(anon|<anonymous>|Object\.<anonymous>|fs\.|Module\.|node:)/.test(n))
    const skip = /^(safeStat|safeMtime|readSettingsMtimes|currentSettingsMtimes|AdminManagedCache\.read|ManagedPolicyAuthority\.readAdminContent|adminManagedContent|cachedPolicyParse|readPolicyFile|readRawPolicyFrom|readUserManagedCached|adminPolicyIdentity|Array\.\w+)$/
    const rest = own.filter((n) => !skip.test(n))
    return own.length - rest.length + ':' + rest.slice(0, 6).join('<')
  }
  const slowFile = process.env.METIS_QA_SLOW
  let slowMs = 0
  const read = fs.readFileSync
  const look = () => { if (slowFile) try { slowMs = Number(read(slowFile, 'utf8')) || 0 } catch { slowMs = 0 } }
  if (slowFile) setInterval(look, 200).unref()
  const cell = new Int32Array(new SharedArrayBuffer(4))
  const hang = () => { if (slowMs) { look(); if (slowMs) Atomics.wait(cell, 0, 0, slowMs) } }
  const later = (run) => (slowMs ? new Promise((r) => setTimeout(r, slowMs)).then(run) : run())
  const names = ['readFile', 'open', 'stat', 'lstat', 'readdir', 'access', 'realpath', 'writeFile', 'rename', 'copyFile', 'mkdir', 'unlink', 'rm', 'appendFile', 'write', 'writev', 'read', 'fsync', 'fdatasync', 'fstat', 'close', 'ftruncate', 'truncate', 'utimes', 'chmod', 'cp', 'rmdir', 'readlink', 'opendir', 'mkdtemp']
  for (const n of names) {
    const real = fs.promises[n]
    if (typeof real !== 'function') continue
    fs.promises[n] = function (path, ...rest) {
      const at = performance.now()
      const p = later(() => real.call(this, path, ...rest))
      const end = () => note('async', n, path, at, performance.now() - at)
      p.then(end, end)
      return p
    }
    const cb = fs[n]
    if (typeof cb === 'function') {
      const custom = cb[require('node:util').promisify.custom]
      fs[n] = function (path, ...rest) {
        const at = performance.now()
        const last = rest.at(-1)
        if (typeof last === 'function') rest[rest.length - 1] = function (...a) { note('callback', n, path, at, performance.now() - at); return last.apply(this, a) }
        if (slowMs) { setTimeout(() => cb.call(this, path, ...rest), slowMs); return }
        return cb.call(this, path, ...rest)
      }
      Object.assign(fs[n], cb)
      if (custom) fs[n][require('node:util').promisify.custom] = custom
    }
  }
  {
    // The event name of every audit record, as it reaches the disk.
    for (const n of ['writeFileSync', 'appendFileSync', 'writeSync']) {
      const real = fs[n]
      fs[n] = function (path, data, ...rest) {
        try {
          const text = String(data)
          if (text.includes('"seq":') && text.includes('"event":')) for (const l of text.split('\n')) { const e = /"event":"([^"]+)"/.exec(l); if (e) note('audit-event', e[1], '', performance.now(), 0) }
        } catch {}
        return real.call(this, path, data, ...rest)
      }
    }
  }
  for (const n of [...names, 'exists'].map((x) => `${x}Sync`)) {
    const real = fs[n]
    if (typeof real !== 'function') continue
    fs[n] = Object.assign(function (path, ...rest) {
      if (n === 'existsSync' && /[\\/](package\.json|app\.asar)$/.test(String(path))) return real.call(this, path, ...rest) // a packaged app never asks
      const at = performance.now()
      try { hang(); return real.call(this, path, ...rest) } finally { note('sync', n, String(path ?? '').slice(-60) + ' @' + who(), at, performance.now() - at) }
    }, real)
  }
  let last = performance.now()
  setInterval(() => { const now = performance.now(); if (now - last > 120) note('gap', 'main', '', last, now - last - 20); last = now }, 20)
  require('node:module').syncBuiltinESMExports()
  const { ipcMain } = require('electron')
  const handle = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = (channel, fn) =>
    handle(channel, async (...a) => {
      const at = performance.now()
      try { return await fn(...a) } finally { note('ipc', channel, '', at, performance.now() - at) }
    })
}

// While <METIS_QA_TAB>.on exists: a CPU profile of main, saved when the file goes away.
if (process.env.METIS_QA_TAB) {
  const fs = require('node:fs')
  const { Session } = require('node:inspector')
  const flag = `${process.env.METIS_QA_TAB}.on`
  const stat = fs.statSync
  const save = fs.writeFileSync
  const session = new Session()
  session.connect()
  session.post('Profiler.enable')
  session.post('Profiler.setSamplingInterval', { interval: 500 })
  let on = false
  let n = 0
  setInterval(() => {
    let there = true
    try { stat(flag) } catch { there = false }
    if (there === on) return
    on = there
    if (on) session.post('Profiler.start')
    else session.post('Profiler.stop', (_e, r) => { if (r) save(`${process.env.METIS_QA_TAB}.${++n}.cpuprofile`, JSON.stringify(r.profile)) })
  }, 20).unref()
}

}
