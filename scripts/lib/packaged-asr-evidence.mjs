// MQA-306: passive release-harness observation, not an application IPC or engine override.
// Self-contained because Playwright serializes this function into the real Electron main process.
export function installAsrObserver({ utilityProcess }) {
  const observation = { sequence: 0, hosts: [] }
  globalThis.__metisPackagedAsrGate = observation
  const fork = utilityProcess.fork.bind(utilityProcess)
  utilityProcess.fork = (...args) => {
    const child = fork(...args)
    const entry = String(args[0])
    if (!/(?:^|[\\/])(?:whisper|parakeet)-asr-host\.js$/.test(entry)) return child
    const host = { entry, serviceName: args[2]?.serviceName, pid: child.pid, requests: [] }
    observation.hosts.push(host)
    const pending = new Map()
    let tier
    let modelsPath
    child.on('spawn', () => {
      host.pid = child.pid
    })
    const postMessage = child.postMessage.bind(child)
    child.postMessage = (...messages) => {
      const message = messages[0]
      if (message?.type === 'init') modelsPath = message.modelsPath
      if (message?.type === 'transcribe') {
        const request = {
          id: message.id,
          sequence: ++observation.sequence,
          pcmBytes: message.pcm?.byteLength,
          files: message.files ? { ...message.files } : undefined
        }
        host.requests.push(request)
        pending.set(message.id, request)
      }
      // Forward the very same message/ports to the original child. Never synthesize a reply or PCM.
      return postMessage(...messages)
    }
    child.on('message', (message) => {
      if (message?.type === 'ready') tier = message.tier
      const request = pending.get(message?.id)
      if (!request || (message.type !== 'result' && message.type !== 'error')) return
      pending.delete(message.id)
      request.complete = true
      request.tier = tier
      request.modelsPath = modelsPath
      if (message.type === 'error') request.error = message.message || 'native decode failed'
      else request.text = message.text
    })
    child.on('exit', (code) => {
      for (const request of pending.values()) {
        request.error = `native helper exited during decode (code ${code ?? 'unknown'})`
      }
      pending.clear()
    })
    return child
  }
}

const WHISPER_MODEL = 'Xenova/whisper-base'
const PARAKEET_MODEL = 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8'
// Whisper also runs as sherpa-onnx inside the Parakeet utility process (parakeet.ts whisperSherpaTranscribe):
// a 'transcribe' request whose files are { kind: 'whisper', encoder, decoder, tokens } from one tier the app
// provisioned and digest-verified under <userData>/whisper-sherpa/<tier>/ (whisper-device-provisioner.ts).
const WHISPER_SHERPA_TIERS = { 'whisper-base': 'base', 'whisper-small': 'small', 'whisper-turbo': 'turbo' }
const normalizePath = (path) =>
  String(path ?? '')
    .replace(/\\/g, '/')
    .replace(/\/+$/, '')
    .toLowerCase()
const recognizable = (text) => /seven million|revenue/i.test(String(text ?? ''))

/** The sherpa-onnx Whisper tier a request decoded with, or null when its files are not one tier's set. */
function whisperSherpaTier(files, sherpaRoot) {
  if (files?.kind !== 'whisper' || !sherpaRoot) return null
  for (const [tier, prefix] of Object.entries(WHISPER_SHERPA_TIERS)) {
    const dir = `${sherpaRoot}/${tier}`
    if (
      normalizePath(files.encoder) === `${dir}/${prefix}-encoder.int8.onnx` &&
      normalizePath(files.decoder) === `${dir}/${prefix}-decoder.int8.onnx` &&
      normalizePath(files.tokens) === `${dir}/${prefix}-tokens.txt`
    )
      return tier
  }
  return null
}

const LABEL = { whisper: 'Whisper', parakeet: 'Parakeet', tinyasr: 'TinyASR' }

const hostKind = (host) => {
  const entry = normalizePath(host.entry)
  if (entry.endsWith('/whisper-asr-host.js')) return 'whisper'
  if (entry.endsWith('/parakeet-asr-host.js')) return 'parakeet'
  return null
}

/** The model a request ran. One helper serves several, so its files say which; only Parakeet's carry no kind, and
 *  the import helper is sent none. */
export const requestModel = (host, request) =>
  request.files?.kind ?? (hostKind(host) === 'whisper' ? 'whisper' : 'parakeet')

/** Whether every file of a TinyASR request is in the folder the app downloads and checks them into. */
function downloadedTinyAsrFiles(files, root) {
  const paths = [...(files.packs ?? []).map((pack) => pack.path), files.voiceDetector]
  if (files.detector !== null) paths.push(files.detector)
  return !!root && !!files.packs?.length && paths.every((path) => normalizePath(path).startsWith(`${root}/`))
}

export function assertPackagedAsrEvidence(engine, evidence) {
  if (!Object.hasOwn(LABEL, engine)) throw new Error(`Unsupported ASR gate engine: ${engine}`)
  if (!recognizable(evidence.transcript))
    throw new Error(`${engine}: the saved transcript has no recognizable fixture content`)
  if (/whisper transcriber unavailable|falling back to Parakeet/i.test(evidence.mainLog ?? '')) {
    throw new Error(`${engine}: the import used a silent Whisper-to-Parakeet fallback`)
  }
  const root = normalizePath(evidence.resourcesPath)
  if (!root) throw new Error('Missing packaged resources path')
  const sherpaRoot = normalizePath(evidence.whisperSherpaRoot)
  const tinyAsrRoot = normalizePath(evidence.tinyAsrRoot)
  const results = []
  const processIds = new Set()
  const models = new Set()
  let unfinished = 0
  for (const host of evidence.hosts ?? []) {
    const kind = hostKind(host)
    if (!kind) continue
    // An import may also ask Parakeet for its language (probe/vote): only the requests of the model asked for count.
    const requests = host.requests.filter(
      (request) => request.sequence > evidence.afterSequence && requestModel(host, request) === engine
    )
    if (!requests.length) continue
    const serviceMatches =
      kind === 'whisper'
        ? host.serviceName === 'metis-whisper-import'
        : /^metis-parakeet-asr-\d+$/.test(host.serviceName ?? '')
    if (
      normalizePath(host.entry) !== `${root}/app.asar/out/main/${kind}-asr-host.js` ||
      !serviceMatches ||
      !Number.isInteger(host.pid) ||
      host.pid <= 0
    ) {
      throw new Error(`${engine}: native helper identity is not the expected packaged utility process`)
    }
    for (const request of requests) {
      if (request.error) throw new Error(`${engine}: ${request.error}`)
      if (!request.complete) {
        unfinished += 1
        continue
      }
      if (!Number.isInteger(request.pcmBytes) || request.pcmBytes <= 0 || request.pcmBytes % 4 !== 0) {
        throw new Error(`${engine}: native result has no matching PCM decode request`)
      }
      if (engine === 'whisper' && kind === 'whisper') {
        if (request.tier !== WHISPER_MODEL) throw new Error(`Whisper model mismatch: ${request.tier ?? 'unknown'}`)
        if (normalizePath(request.modelsPath) !== `${root}/models`) {
          throw new Error('Whisper did not decode with the bundled installation models')
        }
        models.add(WHISPER_MODEL)
      } else if (engine === 'whisper') {
        const tier = whisperSherpaTier(request.files, sherpaRoot)
        if (!tier) throw new Error('Whisper did not decode with a provisioned sherpa-onnx Whisper tier')
        models.add(`sherpa-onnx ${tier}`)
      } else if (engine === 'tinyasr') {
        if (!downloadedTinyAsrFiles(request.files, tinyAsrRoot)) {
          throw new Error('TinyASR did not decode with the files the app downloaded')
        }
        for (const pack of request.files.packs) models.add(`TinyASR ${normalizePath(pack.path).split('/').pop()}`)
      } else {
        for (const [key, name] of Object.entries({
          encoder: 'encoder.int8.onnx',
          decoder: 'decoder.int8.onnx',
          joiner: 'joiner.int8.onnx',
          tokens: 'tokens.txt'
        })) {
          if (normalizePath(request.files?.[key]) !== `${root}/asr/${PARAKEET_MODEL}/${name}`) {
            throw new Error(`Parakeet model mismatch: ${key}`)
          }
        }
        models.add(PARAKEET_MODEL)
      }
      results.push(request)
      processIds.add(host.pid)
    }
  }
  if (!results.length) throw new Error(`No successful ${LABEL[engine]} native PCM decode was observed`)
  if (unfinished) throw new Error(`${engine}: ${unfinished} native decode request(s) are unfinished`)
  if (!recognizable(results.map((result) => result.text ?? '').join(' '))) {
    throw new Error(`${engine}: the native engine result has no recognizable fixture content`)
  }
  return {
    engine,
    model: [...models].join(', '),
    processIds: [...processIds],
    resultCount: results.length
  }
}
