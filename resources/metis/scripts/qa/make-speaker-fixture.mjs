#!/usr/bin/env node
// Builds the fake-audio fixture for speaker label QA (SPK plan section 7). macOS only: it uses the
// system voices through `say` and `afconvert`. Nothing here is a real person and nothing is committed.
//
//   node scripts/qa/make-speaker-fixture.mjs --out "$TMPDIR/spk-fixture"
//
// Writes, all 16 kHz mono 16-bit WAV:
//   them-two-voices.wav  about 90 s: A, B, A, B, A+B overlap for 3 s, B, A, with 0.4 s gaps
//   them-one-voice.wav   about 30 s, voice A only
//   mic-operator.wav     about 30 s, the operator side (a third voice)
//   truth.json           [{ startMs, endMs, voice: 'A' | 'B' | 'A+B' }] for them-two-voices.wav
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const RATE = 16_000
const VOICE_A = 'Samantha'
const VOICE_B = 'Daniel'
const VOICE_OPERATOR = 'Fred'
const GAP_SAMPLES = Math.round(0.4 * RATE)
const OVERLAP_SAMPLES = 3 * RATE

const TEXTS = {
  A: [
    'Thanks everyone for joining. The goal of this call is to agree the plan for the next quarter, so let me start with the numbers we saw in the last review and where the main gaps are.',
    'On the delivery side we are two weeks ahead of the schedule, which gives us room to add the reporting feature that the customer asked for in the workshop last month.',
    'I would like to propose that we keep the same team for the next phase, because the handover cost is high and the people already know the data model very well.',
    'To summarise, we agree on the scope, we agree on the dates, and the open question is only the budget for the integration work, which I will take to the steering committee.',
    'Before we close, please send me any remaining comments by the end of the week so that the final document can go out on Monday morning.',
    'Another point from my side is the testing environment, which has been unstable since the upgrade and needs a clear owner before we go any further with the release.'
  ],
  B: [
    'Thank you. From our side the main concern is the integration with the legacy system, because the interface is poorly documented and the vendor is slow to answer our questions.',
    'We have looked at two options, a full rewrite of the connector or a thin adapter on top of what exists today, and the adapter is cheaper but carries more risk in the long run.',
    'The security review is also still open, and we cannot sign the contract until the auditors have confirmed that the data stays inside the region at all times.',
    'I can commit to a first estimate by Thursday, but it will have a wide margin, so please treat it as a range and not as a final price for the work.'
  ],
  OPERATOR: [
    'Good morning, I am calling about the order that we placed last week. The delivery date on the confirmation does not match what we discussed, and I would like to understand why it changed.',
    'Could you also tell me who is responsible for the follow up, because I have been passed between three different people and nobody seems to own the problem so far.'
  ]
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}

function assertVoices() {
  const listing = execFileSync('say', ['-v', '?'], { encoding: 'utf8' })
  for (const voice of [VOICE_A, VOICE_B, VOICE_OPERATOR]) {
    if (!new RegExp(`^${voice}\\b`, 'm').test(listing)) {
      throw new Error(`System voice "${voice}" is not installed. Pick another with: say -v '?'`)
    }
  }
}

/** Speaks `text` and returns 16 kHz mono samples as Int16Array. */
function speak(voice, text, workDir, name) {
  const aiff = join(workDir, `${name}.aiff`)
  const wav = join(workDir, `${name}.wav`)
  execFileSync('say', ['-v', voice, '-o', aiff, text])
  execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', aiff, wav])
  const samples = readWav(wav)
  if (samples.length < RATE) {
    throw new Error(`"say" produced no audio for ${name}; speech synthesis may be blocked in this environment.`)
  }
  return samples
}

/** Minimal RIFF reader: finds the data chunk and returns its 16-bit samples. */
function readWav(path) {
  const buf = readFileSync(path)
  let offset = 12
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4)
    const size = buf.readUInt32LE(offset + 4)
    if (id === 'data') {
      const end = Math.min(buf.length, offset + 8 + size)
      const out = new Int16Array((end - offset - 8) >> 1)
      for (let i = 0; i < out.length; i++) out[i] = buf.readInt16LE(offset + 8 + i * 2)
      return out
    }
    offset += 8 + size + (size % 2)
  }
  throw new Error(`No data chunk in ${path}`)
}

function writeWav(path, samples) {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(36 + samples.length * 2, 4)
  header.write('WAVEfmt ', 8, 'ascii')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(RATE, 24)
  header.writeUInt32LE(RATE * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(samples.length * 2, 40)
  writeFileSync(path, Buffer.concat([header, Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)]))
}

function mix(a, b) {
  const n = Math.min(a.length, b.length)
  const out = new Int16Array(n)
  for (let i = 0; i < n; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(a[i] * 0.7 + b[i] * 0.7)))
  return out
}

/** Appends parts one after another with a gap between them and returns the samples and the truth table. */
function timeline(parts) {
  const chunks = []
  const truth = []
  let at = 0
  for (const part of parts) {
    chunks.push(part.samples, new Int16Array(GAP_SAMPLES))
    truth.push({
      startMs: Math.round((at / RATE) * 1000),
      endMs: Math.round(((at + part.samples.length) / RATE) * 1000),
      voice: part.voice
    })
    at += part.samples.length + GAP_SAMPLES
  }
  const out = new Int16Array(at)
  let cursor = 0
  for (const chunk of chunks) {
    out.set(chunk, cursor)
    cursor += chunk.length
  }
  return { samples: out, truth }
}

const outDir = resolve(arg('out') ?? join(tmpdir(), 'spk-fixture'))
assertVoices()
mkdirSync(outDir, { recursive: true })
const work = mkdtempSync(join(tmpdir(), 'spk-say-'))
try {
  const a = TEXTS.A.map((text, i) => speak(VOICE_A, text, work, `a${i}`))
  const b = TEXTS.B.map((text, i) => speak(VOICE_B, text, work, `b${i}`))
  const op = TEXTS.OPERATOR.map((text, i) => speak(VOICE_OPERATOR, text, work, `op${i}`))
  for (const [name, clip] of [
    ['A3', a[3]],
    ['B2', b[2]]
  ]) {
    if (clip.length < OVERLAP_SAMPLES) throw new Error(`${name} is shorter than the 3 s overlap`)
  }

  const overlap = mix(a[3].subarray(0, OVERLAP_SAMPLES), b[2].subarray(0, OVERLAP_SAMPLES))
  const two = timeline([
    { voice: 'A', samples: a[0] },
    { voice: 'B', samples: b[0] },
    { voice: 'A', samples: a[1] },
    { voice: 'B', samples: b[1] },
    { voice: 'A+B', samples: overlap },
    { voice: 'B', samples: b[3] },
    { voice: 'A', samples: a[2] }
  ])
  writeWav(join(outDir, 'them-two-voices.wav'), two.samples)
  writeFileSync(join(outDir, 'truth.json'), `${JSON.stringify(two.truth, null, 2)}\n`)
  const one = timeline([
    { voice: 'A', samples: a[4] },
    { voice: 'A', samples: a[5] }
  ])
  writeWav(join(outDir, 'them-one-voice.wav'), one.samples)
  writeWav(join(outDir, 'mic-operator.wav'), timeline(op.map((samples) => ({ voice: 'OP', samples }))).samples)
  console.log(
    `[make-speaker-fixture] wrote fixture to ${outDir} (them-two-voices ${(two.samples.length / RATE).toFixed(1)} s)`
  )
} finally {
  rmSync(work, { recursive: true, force: true })
}
