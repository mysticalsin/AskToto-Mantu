/**
 * Apple Speech ASR engine (SFSpeechRecognizer, fully on-device) — the opt-in THIRD live-transcription
 * engine alongside Whisper (default) and Parakeet. Unlike Parakeet/Whisper, it needs no bundled model:
 * it runs through the metis-mac-helper Swift sidecar (native/mac-helper/main.swift's `transcribe`
 * subcommand), which forces requiresOnDeviceRecognition — audio never leaves the Mac, and no Apple
 * Intelligence toggle is required (SFSpeechRecognizer has shipped on-device dictation since macOS 13).
 *
 * Same batch-per-window contract as Parakeet: one mono 16kHz Float32 window in, one text result out.
 * An absent engine resolves to ''; a failed run rejects and the renderer's engine-agnostic
 * fallback counts it.
 */
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { unlinkSync, writeFileSync } from 'node:fs'
import { readdir, stat, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { macHelperPath, macHelperPresent } from './mac-helper'
import { mainLog } from './logger'
import { APPLE_LOCALES } from '@shared/lang-id'

const SAMPLE_RATE = 16000
const TRANSCRIBE_TIMEOUT_MS = 15_000

/** True when this platform + build can even attempt Apple Speech (darwin + the mac-helper sidecar is
 *  present). Does NOT mean authorization has been granted — that's resolved lazily per call, same as
 *  Parakeet's model-readiness check is separate from whether decoding actually succeeds. */
export function appleSpeechAvailable(): boolean {
  return process.platform === 'darwin' && macHelperPresent()
}

/** Map the asrLanguage setting to a recognizer locale, or undefined for 'auto'/unknown values (the
 *  helper then uses the Mac's system locale — the pre-existing behavior). */
export function appleSpeechLocale(asrLanguage: string | undefined): string | undefined {
  if (!asrLanguage || asrLanguage === 'auto') return undefined
  return (APPLE_LOCALES as Record<string, string>)[asrLanguage]
}

/** Encode one mono Float32 PCM window as a 44-byte-header 16-bit PCM WAV buffer (16kHz, matching the
 *  ASR pipeline's fixed sample rate throughout). Pure — unit-tested directly. */
export function encodeWav16kMono(samples: Float32Array): Buffer {
  const bytesPerSample = 2
  const blockAlign = bytesPerSample // mono
  const byteRate = SAMPLE_RATE * blockAlign
  const dataSize = samples.length * bytesPerSample
  const buffer = Buffer.alloc(44 + dataSize)

  buffer.write('RIFF', 0, 'ascii')
  buffer.writeUInt32LE(36 + dataSize, 4)
  buffer.write('WAVE', 8, 'ascii')
  buffer.write('fmt ', 12, 'ascii')
  buffer.writeUInt32LE(16, 16) // fmt chunk size (PCM)
  buffer.writeUInt16LE(1, 20) // audio format: 1 = PCM
  buffer.writeUInt16LE(1, 22) // channels: mono
  buffer.writeUInt32LE(SAMPLE_RATE, 24)
  buffer.writeUInt32LE(byteRate, 28)
  buffer.writeUInt16LE(blockAlign, 32)
  buffer.writeUInt16LE(16, 34) // bits per sample
  buffer.write('data', 36, 'ascii')
  buffer.writeUInt32LE(dataSize, 40)

  let offset = 44
  for (let i = 0; i < samples.length; i++) {
    // Clamp before scaling so out-of-range input (shouldn't happen from the AudioWorklet, but a bad
    // sample must never wrap around into noise) never produces int16 overflow.
    const clamped = Math.max(-1, Math.min(1, samples[i]))
    const int16 = Math.round(clamped * (clamped < 0 ? 0x8000 : 0x7fff))
    buffer.writeInt16LE(int16, offset)
    offset += 2
  }
  return buffer
}

/** Why a helper run failed, or null when it did not: the recognizer reports a silent window as an error too. */
export function appleSpeechFailure(code: number | null, stderr: string): string | null {
  // The message is localized, so the helper also prints the error's domain and code (1110: no speech was
  // recognized). The English text covers older helpers.
  if (code === 0 || /\[kAFAssistantErrorDomain 1110\]|no speech detected/i.test(stderr)) return null
  return stderr.trim().slice(0, 300) || `Apple Speech helper exited ${code}`
}

/**
 * Transcribe one mono 16kHz Float32 PCM window → text, via the mac-helper `transcribe` subcommand.
 * Silence and an absent engine resolve to ''. A failed run rejects, so the caller can count it and switch
 * engines instead of treating it as silence.
 */
export async function appleSpeechTranscribe(samples: Float32Array, locale?: string): Promise<string> {
  if (!appleSpeechAvailable()) return ''

  const tmpPath = join(tmpdir(), `metis-apple-speech-${randomUUID()}.wav`)
  try {
    // Meeting speech: owner-only, never the default umask (D9-12).
    writeFileSync(tmpPath, encodeWav16kMono(samples), { mode: 0o600 })
  } catch (e) {
    mainLog.warn('[apple-speech] wav write failed', e instanceof Error ? e.message : String(e))
    throw e
  }

  try {
    return await new Promise<string>((resolve, reject) => {
      let proc: ReturnType<typeof spawn>
      try {
        // The optional trailing locale pins the recognizer's language (see main.swift's runTranscribe);
        // omitted → the helper keeps its original system-locale behavior.
        const args = locale ? ['transcribe', tmpPath, locale] : ['transcribe', tmpPath]
        proc = spawn(macHelperPath(), args, { stdio: ['ignore', 'pipe', 'pipe'] })
      } catch (e) {
        mainLog.warn('[apple-speech] spawn failed', e instanceof Error ? e.message : String(e))
        reject(e)
        return
      }
      let settled = false
      const settle = (value: string | Error): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (typeof value === 'string') resolve(value)
        else reject(value)
      }
      const timer = setTimeout(() => {
        proc.kill('SIGKILL')
        settle(new Error('Apple Speech timed out'))
      }, TRANSCRIBE_TIMEOUT_MS)
      let stdout = ''
      let stderr = ''
      proc.stdout?.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')))
      proc.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')))
      proc.once('error', (e) => {
        mainLog.warn('[apple-speech] process error', e instanceof Error ? e.message : String(e))
        settle(e)
      })
      // 'close', never 'exit' (same reasoning as mac-helper.ts's OCR path): 'exit' can fire while piped
      // stdout still has undelivered chunks in flight, truncating the transcript on exactly the longer
      // utterances this engine exists to transcribe.
      proc.once('close', (code) => {
        if (code !== 0) {
          const failure = appleSpeechFailure(code, stderr)
          if (failure) mainLog.warn(`[apple-speech] exited ${code}: ${failure}`)
          settle(failure ? new Error(failure) : '')
          return
        }
        settle(stdout.trim())
      })
    })
  } finally {
    try {
      unlinkSync(tmpPath)
    } catch {
      /* best-effort cleanup */
    }
  }
}

const TEMP_WAV = /^metis-apple-speech-[0-9a-f-]+\.wav$/i
const STALE_TEMP_MS = 60_000

/**
 * Boot sweep (D9-12): a crash or kill between the write and the `finally` unlink leaves meeting speech in
 * TMPDIR. Removes `metis-apple-speech-*.wav` older than a minute (an instance still decoding keeps its own
 * fresh file). Async, best-effort, never throws.
 */
export async function sweepAppleSpeechTemp(dir: string = tmpdir()): Promise<void> {
  try {
    for (const name of await readdir(dir)) {
      if (!TEMP_WAV.test(name)) continue
      const path = join(dir, name)
      try {
        if (Date.now() - (await stat(path)).mtimeMs > STALE_TEMP_MS) await unlink(path)
      } catch {
        /* already gone, or not ours to remove */
      }
    }
  } catch {
    /* best-effort */
  }
}
