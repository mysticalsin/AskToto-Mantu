import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { JsonLineHelperHost, JsonLineSendResult } from '../../infra/process/json-line-helper-host'
import {
  WIN_OCR_COLD_TIMEOUT_MS,
  WIN_OCR_WARM_TIMEOUT_MS,
  createWinOcrReader,
  parseWinOcrReply,
  winOcrScriptPath,
  winOcrSpawnSpec
} from './win-ocr'

const IMAGE = Buffer.from('fake png bytes').toString('base64')

function reply(id: number, lines: unknown[] = [], extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ id, ok: true, lang: 'fr-FR', width: 1920, height: 1080, ms: 55, lines, ...extra })
}

const TEXT_LINES = [
  { text: 'Revue trimestrielle - Q3 2026 et prochaines étapes', x: 500, y: 120, w: 430, h: 27 },
  { text: "Le chiffre d'affaires a progressé de 12 % en Europe.", x: 500, y: 170, w: 380, h: 14 }
]

/** A host whose replies the test scripts, recording every line and timeout it was sent. */
function fakeHost(replies: Array<(id: number) => JsonLineSendResult>) {
  const sent: Array<{ line: string; timeoutMs: number }> = []
  let stops = 0
  const host: JsonLineHelperHost = {
    generation: 1,
    send: vi.fn(async (line: string, timeoutMs: number) => {
      sent.push({ line, timeoutMs })
      const id = Number(line.slice(0, line.indexOf('\t')))
      const next = replies.shift()
      return next ? next(id) : { kind: 'unavailable' as const }
    }),
    stop: () => {
      stops += 1
    }
  }
  return { host, sent, stops: () => stops }
}

describe('Windows OCR reader', () => {
  it('sends id<TAB>base64 and returns positioned screen text', async () => {
    const { host, sent } = fakeHost([(id) => ({ kind: 'reply', line: reply(id, TEXT_LINES) })])
    const reader = createWinOcrReader({ host })
    const text = await reader.read(IMAGE)
    expect(sent[0].line).toBe(`1\t${IMAGE}`)
    expect(text).toContain('# Revue trimestrielle - Q3 2026')
    expect(text).toContain("Le chiffre d'affaires a progressé de 12 % en Europe.")
    reader.stop()
  })

  it('gives the cold start a long timeout and a warm helper a short one', async () => {
    const ok = (id: number): JsonLineSendResult => ({ kind: 'reply', line: reply(id, TEXT_LINES) })
    const { host, sent } = fakeHost([ok, ok, () => ({ kind: 'timeout' }), ok])
    const reader = createWinOcrReader({ host })
    await reader.read(IMAGE)
    await reader.read(IMAGE)
    expect(await reader.read(IMAGE)).toBeNull()
    await reader.read(IMAGE)
    expect(sent.map((s) => s.timeoutMs)).toEqual([
      WIN_OCR_COLD_TIMEOUT_MS,
      WIN_OCR_WARM_TIMEOUT_MS,
      WIN_OCR_WARM_TIMEOUT_MS,
      // A timed-out helper was killed by the host, so the next read pays a cold start again.
      WIN_OCR_COLD_TIMEOUT_MS
    ])
    reader.stop()
  })

  it('runs one read at a time, in call order', async () => {
    let release: () => void = () => undefined
    const host: JsonLineHelperHost = {
      generation: 1,
      send: vi.fn((line: string) => {
        const id = Number(line.split('\t')[0])
        if (id === 1) {
          return new Promise<JsonLineSendResult>((resolve) => {
            release = () => resolve({ kind: 'reply', line: reply(id, TEXT_LINES) })
          })
        }
        return Promise.resolve({ kind: 'reply', line: reply(id, TEXT_LINES) } as JsonLineSendResult)
      }),
      stop: () => undefined
    }
    const reader = createWinOcrReader({ host })
    const first = reader.read(IMAGE)
    const second = reader.read(IMAGE)
    await Promise.resolve()
    expect(host.send).toHaveBeenCalledTimes(1)
    release()
    await first
    await second
    expect(host.send).toHaveBeenCalledTimes(2)
    reader.stop()
  })

  it('reads a helper error, a malformed reply and junk input as no OCR, and logs only the code', async () => {
    const log = vi.fn()
    const { host, sent, stops } = fakeHost([
      (id) => ({ kind: 'reply', line: JSON.stringify({ id, ok: false, error: 'no-ocr-language' }) }),
      () => ({ kind: 'reply', line: 'not json' })
    ])
    const reader = createWinOcrReader({ host, log })
    expect(await reader.read(IMAGE)).toBeNull()
    expect(await reader.read(IMAGE)).toBeNull()
    expect(await reader.read('data:image/png;base64,abc')).toBeNull()
    expect(sent).toHaveLength(2)
    expect(log.mock.calls.map((c) => c[0])).toEqual(['[win-ocr] no-ocr-language', '[win-ocr] malformed-reply'])
    // Out of step with the helper: the reader restarts it rather than trust the next line.
    expect(stops()).toBeGreaterThanOrEqual(1)
    reader.stop()
  })

  it('returns null for a screen with too little text', async () => {
    const { host } = fakeHost([(id) => ({ kind: 'reply', line: reply(id, [{ text: 'OK', x: 1, y: 1, w: 9, h: 9 }]) })])
    const reader = createWinOcrReader({ host })
    expect(await reader.read(IMAGE)).toBeNull()
    reader.stop()
  })

  it('stops the helper after the idle period', async () => {
    vi.useFakeTimers()
    try {
      const { host, stops } = fakeHost([(id) => ({ kind: 'reply', line: reply(id, TEXT_LINES) })])
      const reader = createWinOcrReader({ host, idleStopMs: 1_000 })
      await reader.read(IMAGE)
      expect(stops()).toBe(0)
      vi.advanceTimersByTime(1_001)
      expect(stops()).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('Windows OCR reply parsing', () => {
  it('accepts only a well-formed reply to this request', () => {
    expect(parseWinOcrReply(reply(3, TEXT_LINES), 3)).toMatchObject({ lang: 'fr-FR', width: 1920, lines: TEXT_LINES })
    expect(parseWinOcrReply(reply(3, TEXT_LINES), 4)).toBeNull()
    expect(parseWinOcrReply(reply(3, [{ text: 'x', x: 'a', y: 1, w: 1, h: 1 }]), 3)).toBeNull()
    expect(parseWinOcrReply('{"id":3,"ok":true}', 3)).toBeNull()
    expect(parseWinOcrReply('[', 3)).toBeNull()
    expect(parseWinOcrReply('{"id":3,"ok":false,"error":"image-too-large"}', 3)).toEqual({ error: 'image-too-large' })
  })
})

describe('Windows OCR launch contract', () => {
  const exists = () => true

  it('the script reads stdin and writes stdout only: no files, no network, no other process', () => {
    const source = readFileSync(join(process.cwd(), 'resources', 'win-ocr', 'metis-win-ocr.ps1'), 'utf8')
      .replace(/\r\n/g, '\n')
      .replace(/^\s*#.*$/gm, '')
    expect(source).not.toMatch(
      /Out-File|Set-Content|Add-Content|WriteAll|StorageFile|Invoke-WebRequest|Invoke-RestMethod|WebClient|HttpClient|Start-Process|Invoke-Expression|\biex\b/i
    )
    expect(source).toContain('[Console]::In')
    expect(source).toContain('TryCreateFromUserProfileLanguages')
  })

  it('is the pinned System32 PowerShell with -File and no argument words', () => {
    const spec = winOcrSpawnSpec({ platform: 'win32', resourcesPath: 'C:\\Program Files\\Metis\\resources', exists })
    expect(spec?.command).toMatch(/System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/i)
    expect(spec?.args.slice(0, 5)).toEqual(['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File'])
    expect(spec?.args).toHaveLength(6)
    expect(spec?.args[5]).toMatch(/win-ocr[\\/]metis-win-ocr\.ps1$/)
  })

  it('finds nothing off Windows or when the script did not ship', () => {
    expect(winOcrScriptPath({ platform: 'darwin', resourcesPath: '/r', exists })).toBeNull()
    expect(winOcrScriptPath({ platform: 'win32', resourcesPath: 'C:\\r', exists: () => false })).toBeNull()
    expect(winOcrSpawnSpec({ platform: 'linux', resourcesPath: '/r', exists })).toBeNull()
  })
})
