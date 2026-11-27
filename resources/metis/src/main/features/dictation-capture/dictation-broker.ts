/**
 * Dictation's call into the existing speech broker. One microphone track, Deepgram Nova-3.
 * The HUD already captured the audio. This does not open a second microphone.
 */
import { float32ToPcm16le } from '../../cloud-stt/pcm'
import type { SpeechBrokerClient, SpeechBrokerClientOptions } from '../../cloud-stt/broker-client'
import type { RelaySpeechSession, RelaySpeechSessionOptions } from '../../cloud-stt/relay-session'
import {
  DICTATION_BROKER_MODEL,
  DICTATION_BROKER_ROUTE,
  dictationBrokerConfigured
} from '@shared/dictation-broker'
import {
  createDictationBrokerLines,
  dictationBrokerLine,
  noteDictationBrokerTranscript,
  type DictationBrokerLineState
} from './dictation-broker-lines'

const LANGUAGE = /^(?:multi|[a-z]{2}(?:-[A-Z]{2})?)$/
const CONSENT_MS = 120_000

export interface DictationBrokerHandle {
  push(samples: Float32Array): void
  line(): string
  onLine(listener: (line: string) => void): void
  finish(): Promise<{ ok: true; text: string } | { ok: false; reason: 'unavailable' | 'no_speech' }>
  cancel(): void
}

export interface DictationCloudBroker {
  configured(): boolean
  open(): Promise<{ ok: true; handle: DictationBrokerHandle } | { ok: false; reason: 'not_configured' | 'unavailable' }>
}

export interface DictationBrokerDeps {
  readBroker(): { transport?: string; engine?: string } | null | undefined
  readLanguage(): string | undefined
  readCredentials(): SpeechBrokerClientOptions | null
  createClient(options: SpeechBrokerClientOptions): SpeechBrokerClient
  createSession(options: RelaySpeechSessionOptions): ReturnType<typeof RelaySpeechSession.create>
  now(): number
}

/** The broker language for this turn. Auto asks for multi, then English when multi is not offered. */
export function dictationBrokerLanguage(requested: string | undefined, allowed: readonly string[]): string | null {
  const raw = !requested || requested === 'auto' ? 'multi' : requested
  if (!LANGUAGE.test(raw)) return null
  if (allowed.includes(raw)) return raw
  if (raw === 'multi' && allowed.includes('en')) return 'en'
  return null
}

export function createDictationBroker(deps: DictationBrokerDeps): DictationCloudBroker {
  let generation = 0
  return {
    configured: () => dictationBrokerConfigured(deps.readBroker()),
    open: () => openDictationBroker(deps, () => ++generation)
  }
}

async function openDictationBroker(
  deps: DictationBrokerDeps,
  nextGeneration: () => number
): Promise<{ ok: true; handle: DictationBrokerHandle } | { ok: false; reason: 'not_configured' | 'unavailable' }> {
  if (!dictationBrokerConfigured(deps.readBroker())) return { ok: false, reason: 'not_configured' }
  const credentials = deps.readCredentials()
  if (!credentials) return { ok: false, reason: 'not_configured' }
  let client: SpeechBrokerClient
  try {
    client = deps.createClient(credentials)
  } catch {
    return { ok: false, reason: 'not_configured' }
  }
  const capability = await client.capability()
  if (!capability.ok) {
    return {
      ok: false,
      reason: capability.code === 'CONFIG' || capability.code === 'AUTH' ? 'not_configured' : 'unavailable'
    }
  }
  const ready = capability.value
  if (!ready.ready) return { ok: false, reason: 'unavailable' }
  if (ready.routeId !== DICTATION_BROKER_ROUTE || ready.modelId !== DICTATION_BROKER_MODEL)
    return { ok: false, reason: 'unavailable' }
  const language = dictationBrokerLanguage(deps.readLanguage(), ready.languages)
  if (!language) return { ok: false, reason: 'unavailable' }
  const now = deps.now()
  if (!Number.isSafeInteger(now) || now <= 0) return { ok: false, reason: 'unavailable' }
  const captureGeneration = nextGeneration()
  let live = true
  const lines = createDictationBrokerLines()
  let listener: ((line: string) => void) | null = null
  let broken = false
  const publish = (): void => {
    if (!live) return
    try {
      listener?.(dictationBrokerLine(lines))
    } catch {
      /* a display update never fails the turn */
    }
  }
  const created = await deps.createSession({
    client,
    createRequest: {
      operation: 'create-session',
      captureGeneration,
      tracks: ['microphone'],
      language,
      consent: {
        accepted: true,
        captureGeneration,
        tracks: ['microphone'],
        issuedAt: now,
        expiresAt: now + CONSENT_MS
      }
    },
    expectedSelection: { routeId: DICTATION_BROKER_ROUTE, modelId: DICTATION_BROKER_MODEL, language },
    expectedCapability: { configVersion: ready.configVersion, policyVersion: ready.policyVersion },
    isCurrent: () => live,
    onTranscript: (event) => {
      if (!live || event.track !== 'microphone') return
      if (noteDictationBrokerTranscript(lines, event)) publish()
    }
  })
  if (!live) {
    if (created.ok) await created.value.cancel()
    return { ok: false, reason: 'unavailable' }
  }
  if (!created.ok) return { ok: false, reason: created.code === 'CONFIG' || created.code === 'AUTH' ? 'not_configured' : 'unavailable' }
  const session = created.value
  let sequence = 1
  let sampleOffset = 0
  const handle: DictationBrokerHandle = {
    push(samples) {
      if (!live || broken || samples.length === 0) return
      const limit = Math.max(1, Math.floor(session.identity.limits.maxClientFrameBytes / 2))
      for (let offset = 0; offset < samples.length; offset += limit) {
        const slice = samples.subarray(offset, Math.min(samples.length, offset + limit))
        const pcm16le = float32ToPcm16le(slice)
        const pushed = session.pushFrame('microphone', { sequence, sampleOffset, pcm16le })
        if (!pushed.ok) {
          broken = true
          return
        }
        sequence += 1
        sampleOffset += slice.length
      }
    },
    line: () => dictationBrokerLine(lines),
    onLine(next) {
      listener = next
    },
    async finish() {
      if (!live) return { ok: false, reason: 'unavailable' }
      live = false
      listener = null
      try {
        await session.finish()
      } catch {
        void session.cancel()
        return lineOr(lines, broken)
      }
      return lineOr(lines, broken)
    },
    cancel() {
      if (!live) return
      live = false
      listener = null
      void session.cancel()
    }
  }
  return { ok: true, handle }
}

function lineOr(
  lines: DictationBrokerLineState,
  broken: boolean
): { ok: true; text: string } | { ok: false; reason: 'unavailable' | 'no_speech' } {
  const text = dictationBrokerLine(lines)
  if (text) return { ok: true, text }
  return { ok: false, reason: broken ? 'unavailable' : 'no_speech' }
}
