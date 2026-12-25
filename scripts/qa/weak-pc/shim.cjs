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
  if (process.type === 'browser' && process.env.METIS_QA_ENGINE) {
    // {old: leave the repair out, busy: let the engine tidy its memory all the time, log: where to note the final flags}
    const asked = JSON.parse(process.env.METIS_QA_ENGINE)
    const { app } = require('electron')
    const add = app.commandLine.appendSwitch.bind(app.commandLine)
    app.commandLine.appendSwitch = (name, value) => {
      if (value === undefined) return add(name)
      if (name !== 'js-flags') return add(name, value)
      const flags = value.split(' ').filter((flag) => !asked.old || flag !== '--single-threaded-gc')
      if (asked.busy) flags.push('--stress-incremental-marking')
      appendFileSync(asked.log, flags.join(' '))
      return add(name, flags.join(' '))
    }
  }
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
        log({ kind: 'decode', audioMs: request.audioMs, busyMs: now - Math.max(request.at, lastReply), endedAt: Date.now(), pid: process.pid })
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
