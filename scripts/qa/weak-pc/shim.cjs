// Test only. weak-pc/inject.mjs copies this into the built main folder of a throwaway CI package and requires it from
// each entry; no release is built that way. It shows main and its helpers a smaller PC (processor affinity cannot
// change os.cpus() or os.totalmem()) and times every speech window a helper decodes. It changes no security setting.
// A running process waits for the disk here for nothing but the answer to a dialog: a hosted PC's disk pauses for
// seconds at times, and the report would charge that stop to the app.
const { appendFile, appendFileSync, readFileSync } = require('node:fs')
const spec = process.env.METIS_QA_WEAK_PC
if (spec) {
  const os = require('node:os')
  const [cores, ramGB, freeGB] = spec.split(',').map(Number)
  let ending = false
  process.on('exit', () => {
    ending = true
  })
  // A lost log line shows as a missing figure, never as a broken app.
  const log = (row) => {
    const file = process.env.METIS_QA_WEAK_PC_LOG
    if (!file) return
    const line = `${JSON.stringify(row)}\n`
    if (!ending) return appendFile(file, line, () => {})
    try {
      appendFileSync(file, line)
    } catch {}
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
    // The load at rest without the recorder's own.
    if (process.env.METIS_QA_PHASE !== 'the idle windows') {
      require('./qa-weak-pc-profile.cjs').watch(log, entry, `${process.env.METIS_QA_WEAK_PC_LOG}.ask`)
    }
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
                // 16 kHz Float32 mono. The model files of TinyASR, Whisper and Cohere carry their kind, those of Parakeet none.
                // The helper for imports is sent no files: it only runs Whisper.
                waiting.set(data.id, {
                  at: performance.now(),
                  audioMs: data.pcm.byteLength / 4 / 16,
                  engine: data.files ? (data.files.kind ?? 'parakeet') : 'whisper'
                })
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
        log({
          kind: 'decode',
          engine: request.engine,
          audioMs: request.audioMs,
          busyMs: now - Math.max(request.at, lastReply),
          endedAt: Date.now()
        })
        lastReply = now
      }
      return post(message, ...rest)
    }
  }
}

// The long-use check (windows-long-use.mjs): a person's meetings are encrypted by default, and only this app's own
// process can use its OS key store, so the app under test encrypts the history it is given.
const { createCipheriv, randomBytes } = require('node:crypto')
const { readFile, rename, rm, unlink, writeFile } = require('node:fs/promises')
const path = require('node:path')

/** Renamed into place: whoever is reading or listing the folder must not meet half a file. */
async function putFile(file, content) {
  await writeFile(`${file}.tmp`, content)
  await rename(`${file}.tmp`, file)
}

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
async function encryptFiles(files, safeStorage) {
  const result = { count: 0 }
  for (const file of files) {
    try {
      const [, stamp = '', opaque] = /^(\d{4}-\d{2}-\d{2}_\d{6}-)?([0-9a-f]{12}\.md$)?/.exec(path.basename(file))
      const name = opaque ? path.basename(file) : `${stamp}${randomBytes(6).toString('hex')}.md`
      const target = path.join(path.dirname(file), name)
      await putFile(target, encryptMeeting(await readFile(file, 'utf8'), safeStorage))
      if (target !== file) await unlink(file)
      result.count++
    } catch (error) {
      result.error ??= String(error?.message ?? error)
    }
  }
  return result
}

/** Takes <dir>/encrypt.json { files } when it is there and answers in encrypt.done.json { count, error? }. */
async function takeOrder(dir, safeStorage) {
  const request = path.join(dir, 'encrypt.json')
  const done = path.join(dir, 'encrypt.done.json')
  let files
  try {
    files = JSON.parse(await readFile(request, 'utf8')).files
  } catch {
    return // not there, or still being written
  }
  let result
  try {
    await rm(done, { force: true })
    await unlink(request)
    result = await encryptFiles(files, safeStorage)
  } catch (error) {
    result = { count: 0, error: String(error?.message ?? error) }
  }
  await putFile(done, JSON.stringify(result))
}

/** Every helper has the same command line; only the app knows which is which (windows-long-use.mjs, processesOf). */
async function nameHelpers(dir, app) {
  try {
    const helpers = app.getAppMetrics().filter((metric) => metric.type === 'Utility')
    const names = Object.fromEntries(helpers.map((metric) => [metric.pid, metric.name || metric.serviceName]))
    await putFile(path.join(dir, 'processes.json'), JSON.stringify(names))
  } catch {
    // Being read right now: the next second writes it again.
  }
}
module.exports = { encryptMeeting, encryptFiles, takeOrder, nameHelpers }

/** A second after the end of the last round: one that takes longer never meets the next. */
async function everySecond(round) {
  try {
    await round()
  } finally {
    setTimeout(everySecond, 1000, round).unref()
  }
}

// The Windows walk (scripts/qa/windows-walk.mjs): nothing can press a native dialog from the outside, so each one
// is answered from <METIS_QA_WALK>/dialog.json and noted in dialogs.jsonl. Links and folders are not opened.
const walk = process.env.METIS_QA_WALK
// Which model a window of speech was sent to: Parakeet's files carry no kind.
if (walk && !spec && process.parentPort) {
  const port = process.parentPort
  const on = port.on.bind(port)
  port.on = (name, listener) =>
    on(name, (event) => {
      const data = event?.data ?? event
      if (name === 'message' && data?.type === 'transcribe' && data.pcm) {
        const engine = data.files ? (data.files.kind ?? 'parakeet') : 'import'
        appendFile(path.join(walk, 'engines.jsonl'), `${JSON.stringify({ engine, at: Date.now() })}\n`, () => {})
      }
      return listener(event)
    })
}
if (walk && process.type === 'browser' && require('node:worker_threads').isMainThread) {
  const { join } = require('node:path')
  const { app, dialog, safeStorage, shell } = require('electron')
  app.whenReady().then(() => everySecond(() => takeOrder(walk, safeStorage)))
  everySecond(() => nameHelpers(walk, app))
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
