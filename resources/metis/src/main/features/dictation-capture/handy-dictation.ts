/**
 * Dictation's push-to-talk recognizer when Handy is installed.
 *
 * Handy holds a shortcut, then transcribes the whole utterance on release with its local Parakeet model.
 * Métis keeps the hold, the field, and the insertion. This module only turns the sealed 16 kHz samples into text
 * by running Handy's own headless file transcription. Meeting Listen does not come here, and Deepgram stays the
 * broker slot used when Handy is not installed.
 *
 * The binary, the model id and the data directory come from the environment. Nothing here downloads a model.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { HUD_SAMPLE_RATE } from '@shared/dictation-hud'

/** The Parakeet TDT 0.6B v3 quant Handy discovers when that file is in its models directory. */
export const HANDY_PARAKEET_MODEL_ID =
  'handy-computer/parakeet-tdt-0.6b-v3-gguf/parakeet-tdt-0.6b-v3-Q4_K_M.gguf'

const TIMEOUT_MS = 60_000
const MAX_SAMPLES = HUD_SAMPLE_RATE * 120

export interface HandyDictationLaunch {
  readonly binary: string
  readonly modelId: string
  readonly dataHome?: string
}

function plainPath(value: string | undefined): string | null {
  const trimmed = value?.trim()
  if (!trimmed || trimmed.includes('\0')) return null
  return trimmed
}

function handyOnPath(env: NodeJS.ProcessEnv): string | null {
  const path = env.PATH
  if (!path) return null
  const names = process.platform === 'win32' ? ['handy.exe', 'Handy.exe'] : ['handy']
  for (const dir of path.split(delimiter)) {
    if (!dir) continue
    for (const name of names) {
      const candidate = join(dir, name)
      if (existsSync(candidate)) return candidate
    }
  }
  return null
}

/** Where to run Handy, or null when it is not installed and no binary was named. */
export function resolveHandyDictation(env: NodeJS.ProcessEnv = process.env): HandyDictationLaunch | null {
  const named = plainPath(env.METIS_HANDY_BIN)
  const binary = named && existsSync(named) ? named : handyOnPath(env)
  if (!binary) return null
  const modelId = plainPath(env.METIS_HANDY_MODEL) ?? HANDY_PARAKEET_MODEL_ID
  if (modelId.startsWith('-')) return null
  const dataHome = plainPath(env.METIS_HANDY_DATA)
  return { binary, modelId, ...(dataHome ? { dataHome } : {}) }
}

export function handyDictationReady(env: NodeJS.ProcessEnv = process.env): boolean {
  return resolveHandyDictation(env) !== null
}

/** The text field of Handy's `--json` transcript. Null when the output is not that object. */
export function parseHandyTranscript(stdout: string): string | null {
  const lines = stdout.trim().split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim()
    if (!line.startsWith('{')) continue
    try {
      const parsed = JSON.parse(line) as { text?: unknown }
      if (typeof parsed.text === 'string') return parsed.text.trim()
    } catch {
      /* a log line is not the transcript */
    }
  }
  return null
}

/** 16 kHz mono 16-bit PCM, the only WAV Handy’s file transcription accepts. */
export function pcm16Wav(samples: Float32Array, sampleRate = HUD_SAMPLE_RATE): Buffer {
  const data = Buffer.alloc(samples.length * 2)
  for (let i = 0; i < samples.length; i++) {
    const sample = Math.max(-1, Math.min(1, samples[i]))
    data.writeInt16LE(sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff), i * 2)
  }
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

/**
 * Transcribe one sealed dictation with Handy. Empty or non-finite audio returns an empty string and does not
 * start Handy. A missing transcript rejects, and the capture host then says recognition was unavailable.
 */
export function transcribeDictationWithHandy(
  samples: Float32Array,
  launch: HandyDictationLaunch | null = resolveHandyDictation()
): Promise<string> {
  if (!launch) return Promise.reject(new Error('Handy is not available.'))
  if (samples.length === 0 || samples.length > MAX_SAMPLES) return Promise.resolve('')
  for (let i = 0; i < samples.length; i++) {
    if (!Number.isFinite(samples[i])) return Promise.resolve('')
  }
  const dir = mkdtempSync(join(tmpdir(), 'metis-handy-'))
  const wav = join(dir, 'turn.wav')
  writeFileSync(wav, pcm16Wav(samples))
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (error: Error | null, text?: string): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      rmSync(dir, { recursive: true, force: true })
      if (error) reject(error)
      else resolve(text ?? '')
    }
    const child = spawn(launch.binary, ['--transcribe-file', wav, '--model', launch.modelId, '--json'], {
      env: {
        ...process.env,
        ...(launch.dataHome ? { XDG_DATA_HOME: launch.dataHome } : {})
      },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let stdout = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish(new Error('Handy timed out.'))
    }, TIMEOUT_MS)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
      if (stdout.length > 200_000) stdout = stdout.slice(-200_000)
    })
    child.stderr.on('data', () => {
      /* Handy’s log is not the transcript and is not kept */
    })
    child.on('error', (error) => finish(error))
    child.on('close', (code) => {
      if (code !== 0) {
        finish(new Error('Handy did not transcribe.'))
        return
      }
      const text = parseHandyTranscript(stdout)
      if (text === null) finish(new Error('Handy did not transcribe.'))
      else finish(null, text)
    })
  })
}
