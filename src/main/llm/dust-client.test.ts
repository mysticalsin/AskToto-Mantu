import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../logger', () => ({
  mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), silly: vi.fn() }
}))

import { mainLog } from '../logger'
import { createDustClientLogger, dustClientLogLine, scrubDustLogText } from './dust-client'

const fixtureCred = ['dust', 'live', 'fixture', ['0123', '4567', '89ab', 'cdef'].join('')].join('-')
const TOKEN = fixtureCred
const JWT = ['eyJhbGciOiJub25lIn0', 'eyJyZWdpb24iOiJ1cyJ9', ['c2lnbmF0', 'dXJlMTIz'].join('')].join('.')

describe('scrubDustLogText', () => {
  it('removes the exact credential and recognised token shapes', () => {
    const line = `saw ${TOKEN} then ${JWT} then Bearer ${TOKEN}`
    const out = scrubDustLogText(line, TOKEN)
    expect(out).not.toContain(TOKEN)
    expect(out).not.toContain(JWT)
    expect(out).not.toMatch(/eyJ/)
  })

  it('leaves ordinary text alone when the credential is shorter than 4 characters', () => {
    expect(scrubDustLogText('status ok', 'ab')).toBe('status ok')
  })

  it('keeps an empty line empty', () => {
    expect(scrubDustLogText('', TOKEN)).toBe('')
  })
})

describe('dustClientLogLine', () => {
  it('drops benign client noise', () => {
    expect(dustClientLogLine({ code: 'expired_oauth_token_error' }, 'refresh', TOKEN)).toBeNull()
    expect(dustClientLogLine({}, 'operation was aborted', TOKEN)).toBeNull()
  })

  it('strips transcript-bearing fields before the line is built', () => {
    const line = dustClientLogLine(
      { rawText: 'SYNTHETIC-BODY', conversation: { id: 'c' }, message: 'hello there', status: 500 },
      'failed',
      TOKEN
    )
    expect(line).not.toBeNull()
    expect(line).not.toContain('SYNTHETIC-BODY')
    expect(line).not.toContain('hello there')
    expect(line).toContain('500')
    expect(line).not.toContain(TOKEN)
  })

  it('survives a circular log argument and a thrown stringify', () => {
    const args: Record<string, unknown> = { status: 400 }
    args.self = args
    expect(() => dustClientLogLine(args, 'failed', TOKEN)).not.toThrow()
    expect(dustClientLogLine(args, 'failed', TOKEN)).not.toContain(TOKEN)
  })

  it('redacts a credential nested under an unexpected field name', () => {
    const line = dustClientLogLine({ detail: `echo ${TOKEN}` }, 'failed', TOKEN)
    expect(line).not.toContain(TOKEN)
  })
})

describe('createDustClientLogger', () => {
  beforeEach(() => {
    vi.mocked(mainLog.warn).mockClear()
    vi.mocked(mainLog.info).mockClear()
    vi.mocked(mainLog.silly).mockClear()
  })

  it('writes a redacted warning and skips benign errors', () => {
    const logger = createDustClientLogger(TOKEN)
    logger.error({ rawText: 'SYNTHETIC-BODY', note: TOKEN }, 'request failed')
    const blob = vi.mocked(mainLog.warn)
      .mock.calls.map((call) => call.map((part) => String(part)).join(' '))
      .join('\n')
    expect(blob).not.toContain(TOKEN)
    expect(blob).not.toContain('SYNTHETIC-BODY')
    logger.warn({}, 'operation was aborted')
    expect(vi.mocked(mainLog.warn)).toHaveBeenCalledTimes(1)
  })

  it('does not throw when the log sink throws', () => {
    vi.mocked(mainLog.info).mockImplementation(() => {
      throw new Error('sink down')
    })
    const logger = createDustClientLogger(TOKEN)
    expect(() => logger.info({ status: 200 }, 'listed')).not.toThrow()
  })
})
