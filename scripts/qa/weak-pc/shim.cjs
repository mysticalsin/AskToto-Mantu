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
    require('./qa-weak-pc-profile.cjs').watch(log, require('node:path').basename(module.parent?.filename ?? 'unknown'))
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

// The Windows walk (scripts/qa/windows-walk.mjs): nothing can press a native dialog from the outside, so each one
// is answered from <METIS_QA_WALK>/dialog.json and noted in dialogs.jsonl. Links and folders are not opened.
const walk = process.env.METIS_QA_WALK
if (walk && process.type === 'browser' && require('node:worker_threads').isMainThread) {
  const { appendFileSync, readFileSync } = require('node:fs')
  const { join } = require('node:path')
  const { app, dialog, shell } = require('electron')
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
