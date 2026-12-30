// Runs on a hosted runner: loads the built addon in plain Node and drives it with the real model files.
// Throwaway, not for merge.
const { createHash, randomBytes } = require('node:crypto')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const { availableParallelism, tmpdir } = require('node:os')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')
const zlib = require('node:zlib')

const ROOT = join(__dirname, '..', '..', '..')
const REVISION = '0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239'
const BASE = `https://huggingface.co/TelegramMessenger/TinyASR/resolve/${REVISION}/models`
const COMMIT = 'c2e03f26442ab2e4b9e14c3919a85eede2f86d84'
const FILES = {
  en: ['en-es-it-pt.tzf.gz', 32201841, '7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20'],
  fr: ['fr-de.tzf.gz', 32274593, 'bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226'],
  vad: ['silero_vad.onnx.gz', 1936861, '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13'],
  lid: ['tinylid.bin.gz', 3877996, '40237963d6012b31ac8a62a3efe887f0a1a1a07ed6dd99bf0b3e48b739029876']
}
const ADDON =
  process.env.TINY_ADDON ||
  join(ROOT, 'native', 'tinyasr-core', 'prebuilt', `tinyasr-core.${process.platform}-${process.arch}.node`)
const MODELS = join(tmpdir(), 'tiny-models')

let failures = 0
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) failures++
}
const mb = () => Math.round(process.memoryUsage().rss / 1048576)
const ms = (t) => Math.round(performance.now() - t)

async function file(key) {
  const [name, bytes, sha] = FILES[key]
  const path = join(MODELS, name)
  if (!fs.existsSync(path)) {
    fs.mkdirSync(MODELS, { recursive: true })
    const res = await fetch(`${BASE}/${name}`)
    if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`)
    fs.writeFileSync(path, Buffer.from(await res.arrayBuffer()))
  }
  const packed = fs.readFileSync(path)
  if (packed.length !== bytes || createHash('sha256').update(packed).digest('hex') !== sha)
    throw new Error(`${name}: size or SHA-256 differs`)
  return zlib.gunzipSync(packed)
}

const bench = join(ROOT, 'test-fixtures', 'asr-bench')
const manifest = JSON.parse(fs.readFileSync(join(bench, 'manifest.json'), 'utf8'))
function clip(id) {
  const bytes = fs.readFileSync(join(bench, 'pcm', `${id}.f32`))
  const pcm = new Float32Array(bytes.length / 4)
  for (let i = 0; i < pcm.length; i++) pcm[i] = bytes.readFloatLE(i * 4)
  return { pcm, reference: manifest.clips.find((c) => c.id === id).reference }
}

const textOf = (words) => words.reduce((s, w) => s + (s && !w.join ? ' ' : '') + w.text, '')

async function rejects(what, run) {
  try {
    const value = await run()
    check(false, `${what}: resolved ${String(JSON.stringify(value)).slice(0, 80)}`)
  } catch (error) {
    check(true, `${what}: ${String(error.message).slice(0, 120)}`)
  }
}

// Damaged copies of real files, in their own process so that an abort is seen and named.
async function mutate() {
  const core = require(ADDON)
  const [en, vad, lid] = [await file('en'), await file('vad'), await file('lid')]
  let seed = 12345
  const rand = (n) => {
    seed ^= seed << 13
    seed >>>= 0
    seed ^= seed >>> 17
    seed ^= seed << 5
    seed >>>= 0
    return seed % n
  }
  const counts = {}
  const audio = clip('en-us-clean').pcm.subarray(0, 32000)
  for (const [kind, source, rounds] of [
    ['pack', en, 150],
    ['detector', lid, 150],
    ['voice', vad, 60]
  ]) {
    let refused = 0
    let loaded = 0
    let failedLater = 0
    for (let i = 0; i < rounds; i++) {
      let bad
      if (i % 3 === 0) bad = source.subarray(0, rand(source.length))
      else {
        bad = Buffer.from(source)
        // every other one only in the header, where sizes and counts are
        const span = i % 3 === 1 ? Math.min(4096, bad.length) : bad.length
        for (let k = rand(4); k >= 0; k--) bad[rand(span)] = rand(256)
      }
      fs.writeSync(1, `.. ${kind} ${i}\n`)
      try {
        if (kind === 'detector') {
          const detector = await core.loadDetector(bad, vad, 2)
          loaded++
          await detector.detect(audio, ['en', 'fr']).catch(() => failedLater++)
          detector.dispose()
        } else {
          const model = await core.load(kind === 'pack' ? bad : en, kind === 'voice' ? bad : vad, 2)
          loaded++
          await model.transcribe(audio, { language: 'en', beam: 1 }).catch(() => failedLater++)
          model.dispose()
        }
      } catch {
        refused++
      }
    }
    counts[kind] = { rounds, refused, loaded, failedLater }
    console.log(`MUTATIONS ${kind} ${JSON.stringify(counts[kind])}`)
  }
}

async function main() {
  const core = require(ADDON)
  console.log(
    `addon ${ADDON} (${fs.statSync(ADDON).size} bytes), node ${process.version} ${process.platform}-${process.arch}, ${availableParallelism()} processors`
  )
  check(core.coreVersion() === COMMIT, `coreVersion ${core.coreVersion()}`)
  const { scoreTranscript } = await import(pathToFileURL(join(ROOT, 'scripts', 'qa', 'weak-pc', 'speech.mjs')).href)
  const [en, fr, vad, lid] = [await file('en'), await file('fr'), await file('vad'), await file('lid')]
  console.log(`memory before loading ${mb()} MB`)
  let t = performance.now()
  const models = { en: await core.load(en, vad, 2), fr: await core.load(fr, vad, 2) }
  const detector = await core.loadDetector(lid, vad, 2)
  console.log(`loaded two packs and the detector in ${ms(t)} ms, memory ${mb()} MB`)
  console.log(`languages of the en file: ${models.en.languages()} / of the fr file: ${models.fr.languages()}`)

  const speech = { en: clip('en-us-clean'), fr: clip('fr-fr-clean') }
  for (const [language, { pcm, reference }] of Object.entries(speech)) {
    const seconds = pcm.length / 16000
    for (const beam of [4, 1]) {
      t = performance.now()
      const words = await models[language].transcribe(pcm, { language, beam })
      const took = ms(t)
      const { wer } = scoreTranscript(reference, textOf(words))
      console.log(
        `${language} beam ${beam}: ${seconds.toFixed(1)} s in ${took} ms, wrong words ${(wer * 100).toFixed(1)} %\n    ${textOf(words)}`
      )
      check(wer < 0.35, `${language} beam ${beam} transcribes`)
      check(
        words.every((w) => w.start >= 0 && w.end >= w.start && w.end <= seconds + 1),
        `${language} beam ${beam} word times`
      )
    }
    for (const [label, part] of [
      ['whole', pcm],
      ['first 1.8 s', pcm.subarray(0, 28800)]
    ]) {
      t = performance.now()
      const answer = await detector.detect(part, ['en', 'fr'])
      check(answer?.language === language, `detector on ${language} (${label}): ${JSON.stringify(answer)} in ${ms(t)} ms`)
    }
  }
  const phrased = await models.en.transcribe(speech.en.pcm, {
    language: 'en',
    beam: 4,
    phrases: ['Monday morning', 'Friday'],
    phraseScore: 2
  })
  check(textOf(phrased).includes('Friday'), `with context phrases: ${textOf(phrased).slice(0, 90)}`)

  const opt = { language: 'en', beam: 4 }
  const silence = new Float32Array(16000 * 5)
  const quiet = await models.en.transcribe(silence, opt)
  check(quiet.length === 0, `silence gives no words: ${JSON.stringify(quiet)}`)
  check((await detector.detect(silence, ['en', 'fr'])) === null, 'silence gives no language')
  const hiss = Float32Array.from({ length: 16000 * 5 }, (_, i) => (((i * 7919) % 2003) / 2003 - 0.5) * 0.02)
  console.log(
    `hiss: words ${JSON.stringify(textOf(await models.en.transcribe(hiss, opt)))}, language ${JSON.stringify(await detector.detect(hiss, ['en', 'fr']))}`
  )
  console.log(`100 samples: ${JSON.stringify(await models.en.transcribe(new Float32Array(100), opt))}`)

  const one = speech.en.pcm.subarray(0, 16000)
  await rejects('empty audio', () => models.en.transcribe(new Float32Array(0), opt))
  await rejects('over 30 s', () => models.en.transcribe(new Float32Array(480001), opt))
  await rejects('not a number', () => models.en.transcribe(Float32Array.of(0, Number.NaN), opt))
  await rejects('no language', () => models.en.transcribe(one, { language: '', beam: 4 }))
  await rejects('a language the file does not have', () => models.en.transcribe(one, { language: 'fr', beam: 4 }))
  await rejects('unknown language', () => models.en.transcribe(one, { language: 'xx', beam: 4 }))
  await rejects('two languages', () => models.en.transcribe(one, { language: 'en,fr', beam: 4 }))
  await rejects('detector without candidates', () => detector.detect(one, []))
  await rejects('empty pack', () => core.load(Buffer.alloc(0), vad, 2))
  await rejects('random pack', () => core.load(randomBytes(100000), vad, 2))
  await rejects('half a pack', () => core.load(en.subarray(0, en.length >> 1), vad, 2))
  await rejects('a pack still packed', () => core.load(fs.readFileSync(join(MODELS, FILES.en[0])), vad, 2))
  await rejects('the detector as a pack', () => core.load(lid, vad, 2))
  await rejects('a cut voice detector', () => core.load(en, vad.subarray(0, 1000), 2))
  await rejects('a pack as the detector', () => core.loadDetector(en, vad, 2))
  await rejects('half a detector', () => core.loadDetector(lid.subarray(0, lid.length >> 1), vad, 2))
  check(textOf(await models.en.transcribe(one, opt)).length > 0, 'still decodes after all of those')

  const short = speech.en.pcm.subarray(0, 16000 * 8)
  const first = textOf(await models.en.transcribe(short, opt))
  const rss = [mb()]
  t = performance.now()
  let same = 0
  for (let i = 1; i <= 200; i++) {
    if (textOf(await models.en.transcribe(short, opt)) === first) same++
    if (i % 50 === 0) rss.push(mb())
  }
  console.log(`200 decodes of 8 s in ${ms(t)} ms; memory before and after every 50: ${rss.join(', ')} MB`)
  check(same === 200, `200 decodes give the same text (${same})`)
  check(rss.at(-1) - rss[1] < 40, 'memory does not keep growing')

  const together = await Promise.all([
    models.en.transcribe(short, opt),
    models.en.transcribe(short, opt),
    models.fr.transcribe(speech.fr.pcm, { language: 'fr', beam: 4 }),
    detector.detect(short, ['en', 'fr'])
  ])
  check(
    textOf(together[0]) === first && textOf(together[1]) === first && together[2].length > 0 && together[3].language === 'en',
    'calls at the same time'
  )

  const running = [models.en.transcribe(short, opt), models.en.transcribe(short, opt), detector.detect(short, ['en', 'fr'])]
  models.en.dispose()
  models.en.dispose()
  detector.dispose()
  detector.dispose()
  const done = await Promise.all(running)
  check(
    textOf(done[0]) === first && textOf(done[1]) === first && done[2].language === 'en',
    'dispose during a decode: the running calls still answer'
  )
  await rejects('decode after dispose', () => models.en.transcribe(short, opt))
  await rejects('detect after dispose', () => detector.detect(short, ['en', 'fr']))
  try {
    models.en.languages()
    check(false, 'languages() after dispose threw nothing')
  } catch (error) {
    check(true, `languages() after dispose throws: ${error.message}`)
  }
  models.fr.dispose()
  console.log(`memory after dispose ${mb()} MB`)

  const exit = spawnSync(process.execPath, [__filename, 'leave'], { encoding: 'utf8', timeout: 120000 })
  check(
    exit.status === 0 && exit.stdout.includes('left'),
    `a process with a loaded model ends by itself (status ${exit.status}, signal ${exit.signal})`
  )

  const damaged = spawnSync(process.execPath, [__filename, 'mutate'], {
    encoding: 'utf8',
    timeout: 900000,
    maxBuffer: 1 << 26
  })
  const lines = (damaged.stdout || '').trim().split('\n')
  for (const line of lines.filter((l) => l.startsWith('MUTATIONS'))) console.log(line)
  check(
    damaged.status === 0,
    `damaged copies of real files never end the process (status ${damaged.status}, signal ${damaged.signal}); last: ${lines.at(-1)}`
  )
  if (damaged.status !== 0) console.log(String(damaged.stderr).slice(-2000))
  console.log(failures === 0 ? 'PROOF PASSED' : `PROOF FAILED: ${failures}`)
  process.exitCode = failures === 0 ? 0 : 1
}

// Ends with a model still loaded and its threads started.
async function leave() {
  const core = require(ADDON)
  const model = await core.load(await file('en'), await file('vad'), 4)
  await model.transcribe(clip('en-us-clean').pcm.subarray(0, 48000), { language: 'en', beam: 4 })
  console.log('left')
}

const run = { mutate, leave }[process.argv[2]] || main
run().catch((error) => {
  console.error(error)
  process.exit(1)
})
