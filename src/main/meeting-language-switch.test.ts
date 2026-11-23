import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import type WebSocket from 'ws'
import { advanceLanguageProbe } from '../renderer/src/lib/listen-language-probe'
import { CloudSttLiveSession } from './cloud-stt/live-session'

// whisper-import.ts loads Electron and the model-host helpers at import time. These tests never decode
// audio; they only drive the language-follow functions, the same way whisper-import.test.ts does.
const electron = vi.hoisted(() => ({
  app: { isPackaged: false, getPath: () => '/tmp/metis-test-user' },
  net: { fetch: vi.fn() },
  utilityProcess: { fork: vi.fn() }
}))
vi.mock('electron', () => electron)
vi.mock('./logger', () => ({ mainLog: { error: vi.fn(), warn: vi.fn(), info: vi.fn() }, auditLog: vi.fn() }))
vi.mock('./asr-model-download', () => ({
  asrModelRoot: () => '/tmp/metis-test-fetched-models',
  isHighTierAsrModelReady: vi.fn(async () => true)
}))
vi.mock('./asr-bundled-ensure', () => ({
  ensureWhisperFloorAssets: vi.fn(async () => undefined),
  resolveWhisperModelsRoot: vi.fn(async () => '/tmp/metis-test-models')
}))

import { nextDecodeOptions, probeLanguage, reprobeForSwitch, resetLanguageFollow } from './whisper-import'

const fr = 'avec tout ce qu’on met en place au niveau du groupe pour la transformation des équipes'
const en = 'we are going to switch to english now for the rest of this meeting with the whole team'
const uncertain = 'alpha bravo charlie delta echo foxtrot golf hotel'

class MockWs extends EventEmitter {
  static OPEN = 1
  static CONNECTING = 0
  static CLOSING = 2
  static CLOSED = 3
  static instances: MockWs[] = []
  readyState = MockWs.CONNECTING
  bufferedAmount = 0
  sent: unknown[] = []
  constructor(_url: string, _opts?: unknown) {
    super()
    MockWs.instances.push(this)
    queueMicrotask(() => {
      this.readyState = MockWs.OPEN
      this.emit('open')
    })
  }
  send(data: unknown): void {
    this.sent.push(data)
  }
  close(): void {
    this.readyState = MockWs.CLOSED
    this.emit('close')
  }
  terminate(): void {
    this.close()
  }
}

function latestHints(ws: MockWs): string[] | undefined {
  const configs = ws.sent.filter((item): item is string => typeof item === 'string')
  const last = configs.at(-1)
  if (!last) return undefined
  return (JSON.parse(last) as { language_hints?: string[] }).language_hints
}

describe('mid-meeting language switch', () => {
  it('does not stay on the first language when a brief uncertain window interrupts the switch', async () => {
    resetLanguageFollow('auto')
    const probe = vi.fn().mockResolvedValue(fr)
    await probeLanguage(new Float32Array(16), probe)
    probe.mockResolvedValue(en)
    for (let w = 1; w <= 4; w++) nextDecodeOptions()
    await reprobeForSwitch(new Float32Array(16), probe)
    for (let w = 5; w <= 8; w++) nextDecodeOptions()
    probe.mockResolvedValueOnce(uncertain)
    await reprobeForSwitch(new Float32Array(16), probe)
    expect(nextDecodeOptions().language).toBe('french')
    for (let w = 10; w <= 12; w++) nextDecodeOptions()
    probe.mockResolvedValueOnce(en)
    await reprobeForSwitch(new Float32Array(16), probe)
    expect(nextDecodeOptions().language).toBe('english')
  })

  it('retargets an open cloud session when speech switches, without a disconnect or a new Listen', async () => {
    MockWs.instances = []
    const session = new CloudSttLiveSession(
      {
        provider: 'soniox',
        asrLanguage: 'auto',
        sonioxApiKey: 'tok',
        WebSocketImpl: MockWs as unknown as typeof WebSocket
      },
      { onFinal: () => {} }
    )
    await expect(session.start()).resolves.toEqual({ ok: true })
    try {
      session.updateLanguage('auto', 'French')
      session.updateLanguage('auto', 'Spanish')
      await vi.waitFor(
        () => {
          const open = MockWs.instances.filter((ws) => ws.readyState === MockWs.OPEN)
          expect(open.length).toBeGreaterThan(0)
          for (const ws of open) expect(latestHints(ws)).toEqual(['es'])
        },
        { timeout: 400, interval: 10 }
      )
    } finally {
      session.close()
    }
  })

  it('Apple Speech follows the spoken language instead of the locale chosen at Listen start', () => {
    const src = readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
    const at = src.indexOf('ipcMain.handle(IPC.appleSpeechFeed')
    const handler = src.slice(at, src.indexOf('setLocalModelGate', at))
    expect(handler).toContain('noteAppleSpeechTranscript')
    expect(handler).not.toContain('appleSpeechLocale(getSettings().asrLanguage)')
  })

  it('a single bilingual turn does not abandon the current language', () => {
    const next = advanceLanguageProbe({
      detected: 'English',
      pinnedLang: 'French',
      switchRun: null,
      switchAfter: 2,
      mixed: true
    })
    expect(next).toEqual({
      pinnedLang: 'French',
      switchRun: { lang: 'English', count: 1 },
      shouldPin: false
    })
  })

  it('a second bilingual turn adapts off the first language', () => {
    const first = advanceLanguageProbe({
      detected: 'English',
      pinnedLang: 'French',
      switchRun: null,
      switchAfter: 2,
      mixed: true
    })
    const second = advanceLanguageProbe({
      detected: 'English',
      pinnedLang: first.pinnedLang,
      switchRun: first.switchRun,
      switchAfter: 2,
      mixed: true
    })
    expect(second).toEqual({ pinnedLang: 'English', switchRun: null, shouldPin: true })
  })
})
