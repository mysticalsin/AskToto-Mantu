/**
 * A report is handed to the transport only after the redacted preview is accepted.
 * The bytes sent are the preview stored for that id, including when the log changes
 * afterwards. Declining leaves the transport, the shell, and the clipboard untouched.
 * The same id is not handed over twice. A send that fails can be accepted again.
 */
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'
import { submitFeedbackReport, type SubmitFeedbackReportInput } from './submit-feedback-report'

const SENTENCE = 'The committee agreed the river plan stays on the table.'
const EMAIL = 'person@example.invalid'
const POSIX_HOME = '/Users/fixture-user/notes'
const WIN_HOME = 'C:\\Users\\fixture-user\\notes'
const KEPT = 'diag.ready'
const CLIPBOARD = 'clipboard-was-left-alone'

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function sensitiveLog(path: string): string {
  const line = JSON.stringify({ event: KEPT, transcript: SENTENCE, from: EMAIL, path })
  return `${line}\nlevel=info`
}

function decode(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes)
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

interface Harness {
  input: SubmitFeedbackReportInput
  bodies: Uint8Array[]
  opens: string[]
  writes: string[]
  readClipboard: () => string
}

let reportSeq = 0

function gate(patch: Partial<SubmitFeedbackReportInput> = {}): Harness {
  reportSeq += 1
  const bodies: Uint8Array[] = []
  const opens: string[] = []
  const writes: string[] = []
  let clipboard = CLIPBOARD
  const input: SubmitFeedbackReportInput = {
    id: `report-${reportSeq}`,
    accepted: false,
    logText: sensitiveLog(POSIX_HOME),
    timeoutMs: 1_000,
    transport: {
      send(body) {
        bodies.push(Uint8Array.from(body))
      }
    },
    shell: {
      openExternal(url) {
        opens.push(url)
      }
    },
    clipboard: {
      readText: () => clipboard,
      writeText(text) {
        writes.push(text)
        clipboard = text
      }
    },
    sentIds: new Set<string>(),
    ...patch
  }
  return { input, bodies, opens, writes, readClipboard: () => clipboard }
}

function packed(bytes: Uint8Array[], previewBytes: Uint8Array, sha: string, redactions: number): string {
  return [decode(previewBytes), sha, String(redactions), ...bytes.map((body) => decode(body))].join('\n')
}

function expectUntouched(g: Harness): void {
  expect(g.bodies).toEqual([])
  expect(g.opens).toEqual([])
  expect(g.writes).toEqual([])
  expect(g.readClipboard()).toBe(CLIPBOARD)
}

function expectNoSecrets(text: string): void {
  expect(text).not.toContain(SENTENCE)
  expect(text).not.toContain(EMAIL)
  expect(text).not.toContain('fixture-user')
  expect(text).not.toContain(POSIX_HOME)
  expect(text).not.toContain(WIN_HOME)
}

let fetchCalls: unknown[][] = []
const realFetch = globalThis.fetch

beforeEach(() => {
  fetchCalls = []
  globalThis.fetch = ((...args: unknown[]) => {
    fetchCalls.push(args)
    return Promise.reject(new Error('blocked'))
  }) as typeof fetch
})

afterEach(() => {
  try {
    expect(fetchCalls).toEqual([])
  } finally {
    globalThis.fetch = realFetch
  }
})

describe('submitFeedbackReport', () => {
  it('does not send, open a shell, or change the clipboard when the preview is not accepted', async () => {
    const g = gate()
    const held = await submitFeedbackReport(g.input)
    expect(held.sent).toBe(false)
    expectUntouched(g)
    expect(sha256(held.preview.bytes)).toBe(held.preview.sha256)
    expectNoSecrets(packed(g.bodies, held.preview.bytes, held.preview.sha256, held.preview.redactions))
  })

  it('sends the exact preview bytes and the sha256 the preview showed', async () => {
    const g = gate()
    const held = await submitFeedbackReport(g.input)
    g.input.accepted = true
    const sent = await submitFeedbackReport(g.input)
    expect(sent.sent).toBe(true)
    expect(g.bodies).toEqual([held.preview.bytes])
    expect(g.bodies[0]).toBeInstanceOf(Uint8Array)
    expect(sha256(g.bodies[0])).toBe(held.preview.sha256)
    expect(sent.preview.bytes).toEqual(held.preview.bytes)
    expect(sent.preview.sha256).toBe(held.preview.sha256)
    expect(sent.preview.sha256).toMatch(/^[0-9a-f]{64}$/)
    expectUntouched({ ...g, bodies: [] })
  })

  it('omits a transcript sentence, an email, and a home-directory segment from the sent bytes', async () => {
    const g = gate({ accepted: true })
    const sent = await submitFeedbackReport(g.input)
    const text = packed(g.bodies, sent.preview.bytes, sent.preview.sha256, sent.preview.redactions)
    expectNoSecrets(text)
    expect(text).toContain(KEPT)
    expect(text).toContain('level=info')
    expect(sent.preview.redactions).toBeGreaterThan(0)
    expect(g.bodies[0]).toEqual(sent.preview.bytes)
  })

  it('does not send a second body when the same id is accepted again', async () => {
    const g = gate({ accepted: true })
    const first = await submitFeedbackReport(g.input)
    g.input.logText = `level=info ${EMAIL} ${POSIX_HOME}`
    const second = await submitFeedbackReport(g.input)
    expect(first.sent).toBe(true)
    expect(second.sent).toBe(false)
    expect(g.bodies).toEqual([first.preview.bytes])
    expectNoSecrets(packed(g.bodies, second.preview.bytes, second.preview.sha256, second.preview.redactions))
    expect(g.opens).toEqual([])
    expect(g.writes).toEqual([])
    expect(g.readClipboard()).toBe(CLIPBOARD)
  })

  it('sends once for a different id', async () => {
    const g = gate({ accepted: true })
    const first = await submitFeedbackReport(g.input)
    g.input.id = 'report-other'
    const second = await submitFeedbackReport(g.input)
    expect(second.sent).toBe(true)
    expect(g.bodies).toHaveLength(2)
    expect(g.bodies[1]).toEqual(second.preview.bytes)
    expect(sha256(g.bodies[1])).toBe(second.preview.sha256)
    expect(sha256(g.bodies[0])).toBe(first.preview.sha256)
    expectNoSecrets(packed(g.bodies, second.preview.bytes, second.preview.sha256, second.preview.redactions))
  })

  it('treats a padded id as the same report', async () => {
    const g = gate({ accepted: true, id: 'report-pad' })
    await submitFeedbackReport(g.input)
    g.input.id = ' report-pad '
    const second = await submitFeedbackReport(g.input)
    expect(second.sent).toBe(false)
    expect(g.bodies).toHaveLength(1)
  })

  it('drops a Windows home segment and keeps the public marker', async () => {
    const g = gate({ accepted: true, logText: sensitiveLog(WIN_HOME) })
    const sent = await submitFeedbackReport(g.input)
    const text = packed(g.bodies, sent.preview.bytes, sent.preview.sha256, sent.preview.redactions)
    expectNoSecrets(text)
    expect(text).toContain(KEPT)
    expect(text).toContain('level=info')
    expect(g.bodies[0]).toEqual(sent.preview.bytes)
    expect(sha256(g.bodies[0])).toBe(sent.preview.sha256)
  })

  it('drops an email and a macOS home segment from a plain log line', async () => {
    const g = gate({ accepted: true, logText: `level=info ${EMAIL} ${POSIX_HOME}` })
    const sent = await submitFeedbackReport(g.input)
    const text = packed(g.bodies, sent.preview.bytes, sent.preview.sha256, sent.preview.redactions)
    expectNoSecrets(text)
    expect(text).toContain('level=info')
    expect(sent.preview.redactions).toBeGreaterThan(0)
  })

  it('drops a Windows home segment from a plain log line', async () => {
    const g = gate({ accepted: true, logText: `level=info ${EMAIL} ${WIN_HOME}` })
    const sent = await submitFeedbackReport(g.input)
    const text = packed(g.bodies, sent.preview.bytes, sent.preview.sha256, sent.preview.redactions)
    expectNoSecrets(text)
    expect(text).toContain('level=info')
  })

  it('drops a url credential and a markdown file name', async () => {
    const g = gate({
      accepted: true,
      logText: 'level=info https://user:secret-token@example.invalid/diag Notes/Quarterly-plan.md'
    })
    const sent = await submitFeedbackReport(g.input)
    const text = packed(g.bodies, sent.preview.bytes, sent.preview.sha256, sent.preview.redactions)
    expect(text).not.toContain('secret-token')
    expect(text).not.toContain('Quarterly-plan')
    expect(text).toContain('level=info')
    expect(sent.preview.redactions).toBeGreaterThan(0)
  })

  it('lets a thrown send be accepted again, then spends the id', async () => {
    const g = gate({ accepted: true })
    let calls = 0
    g.input.transport = {
      send(body) {
        calls += 1
        if (calls === 1) throw new Error('down')
        g.bodies.push(Uint8Array.from(body))
      }
    }
    const failed = await submitFeedbackReport(g.input)
    expect(failed.sent).toBe(false)
    expect(g.bodies).toEqual([])
    const sent = await submitFeedbackReport(g.input)
    expect(sent.sent).toBe(true)
    expect(g.bodies).toEqual([sent.preview.bytes])
    const again = await submitFeedbackReport(g.input)
    expect(again.sent).toBe(false)
    expect(g.bodies).toHaveLength(1)
    expectNoSecrets(packed(g.bodies, sent.preview.bytes, sent.preview.sha256, sent.preview.redactions))
  })

  it('lets a rejected send be accepted again once', async () => {
    const g = gate({ accepted: true, id: 'report-reject' })
    let calls = 0
    g.input.transport = {
      send(body) {
        calls += 1
        if (calls === 1) return Promise.reject(new Error('down'))
        g.bodies.push(Uint8Array.from(body))
      }
    }
    const failed = await submitFeedbackReport(g.input)
    expect(failed.sent).toBe(false)
    const sent = await submitFeedbackReport(g.input)
    expect(sent.sent).toBe(true)
    expect(g.bodies).toHaveLength(1)
    expect(sha256(g.bodies[0])).toBe(sent.preview.sha256)
  })

  it('does not send a second body when the first send never settles', async () => {
    const g = gate({ accepted: true, timeoutMs: 40 })
    let calls = 0
    g.input.transport = {
      send() {
        calls += 1
        return new Promise<void>(() => {})
      }
    }
    const timedOut = await submitFeedbackReport(g.input)
    expect(timedOut.sent).toBe(false)
    expect(calls).toBe(1)
    const again = await submitFeedbackReport(g.input)
    expect(again.sent).toBe(false)
    expect(calls).toBe(1)
    expect(g.opens).toEqual([])
    expect(g.writes).toEqual([])
  }, 2_000)

  it('sends the same preview once more after a timed-out send fails', async () => {
    const g = gate({ accepted: true, id: 'report-timeout-fail', timeoutMs: 40 })
    let calls = 0
    let rejectLate: (reason?: unknown) => void = () => {}
    g.input.transport = {
      send(body) {
        calls += 1
        g.bodies.push(Uint8Array.from(body))
        if (calls === 1) {
          return new Promise<void>((_resolve, reject) => {
            rejectLate = reject
          })
        }
      }
    }
    const timedOut = await submitFeedbackReport(g.input)
    expect(timedOut.sent).toBe(false)
    expect(calls).toBe(1)
    const during = await submitFeedbackReport(g.input)
    expect(during.sent).toBe(false)
    expect(calls).toBe(1)
    g.input.logText = `level=info ${EMAIL} replaced-after-timeout`
    rejectLate(new Error('down'))
    await wait(20)
    const again = await submitFeedbackReport(g.input)
    expect(again.sent).toBe(true)
    expect(calls).toBe(2)
    expect(g.bodies).toHaveLength(2)
    expect(g.bodies[1]).toEqual(timedOut.preview.bytes)
    expect(sha256(g.bodies[1])).toBe(timedOut.preview.sha256)
    expect(decode(g.bodies[1])).not.toContain('replaced-after-timeout')
    expectNoSecrets(decode(g.bodies[0]))
    expectNoSecrets(decode(g.bodies[1]))
    const third = await submitFeedbackReport(g.input)
    expect(third.sent).toBe(false)
    expect(calls).toBe(2)
    expect(g.opens).toEqual([])
    expect(g.writes).toEqual([])
    expect(g.readClipboard()).toBe(CLIPBOARD)
  }, 2_000)

  it('does not send a second body when a timed-out send later succeeds', async () => {
    const g = gate({ accepted: true, id: 'report-timeout-ok', timeoutMs: 40 })
    let calls = 0
    let resolveLate: () => void = () => {}
    g.input.transport = {
      send(body) {
        calls += 1
        g.bodies.push(Uint8Array.from(body))
        return new Promise<void>((resolve) => {
          resolveLate = resolve
        })
      }
    }
    const timedOut = await submitFeedbackReport(g.input)
    expect(timedOut.sent).toBe(false)
    resolveLate()
    await wait(20)
    g.input.logText = 'level=info replaced-after-success'
    const again = await submitFeedbackReport(g.input)
    expect(again.sent).toBe(false)
    expect(calls).toBe(1)
    expect(g.bodies).toHaveLength(1)
    expect(sha256(g.bodies[0])).toBe(timedOut.preview.sha256)
    expect(decode(g.bodies[0])).not.toContain('replaced-after-success')
    expectNoSecrets(decode(g.bodies[0]))
    expect(g.opens).toEqual([])
    expect(g.writes).toEqual([])
  }, 2_000)

  it('sends one body when two accepts of the same id overlap', async () => {
    const g = gate({ accepted: true, id: 'report-race' })
    let calls = 0
    let release: () => void = () => {}
    const pending = new Promise<void>((resolve) => {
      release = resolve
    })
    g.input.transport = {
      send(body) {
        calls += 1
        g.bodies.push(Uint8Array.from(body))
        return pending
      }
    }
    const first = submitFeedbackReport(g.input)
    const second = submitFeedbackReport(g.input)
    expect(calls).toBe(1)
    release()
    const [a, b] = await Promise.all([first, second])
    expect(g.bodies).toHaveLength(1)
    expect([a.sent, b.sent].sort()).toEqual([false, true])
    expect(sha256(g.bodies[0])).toBe(a.sent ? a.preview.sha256 : b.preview.sha256)
    expectNoSecrets(packed(g.bodies, a.preview.bytes, a.preview.sha256, a.preview.redactions))
  })

  it('does not send when the accept, id, log, ledger, timeout, or side channels are unusable', async () => {
    const badShell = null as unknown as SubmitFeedbackReportInput['shell']
    const badClipboard = null as unknown as SubmitFeedbackReportInput['clipboard']
    const badTransport = null as unknown as SubmitFeedbackReportInput['transport']
    const patches: Array<[string, Partial<SubmitFeedbackReportInput>]> = [
      ['declined', { accepted: false }],
      ['missing accept', { accepted: undefined as unknown as boolean }],
      ['string accept', { accepted: 'true' as unknown as boolean }],
      ['numeric accept', { accepted: 1 as unknown as boolean }],
      ['empty id', { id: '' }],
      ['blank id', { id: '   ' }],
      ['non-string id', { id: 4 as unknown as string }],
      ['object log', { logText: { transcript: SENTENCE, from: EMAIL } as unknown as string }],
      ['numeric log', { logText: 12 as unknown as string }],
      ['null log', { logText: null as unknown as string }],
      ['string timeout', { timeoutMs: '40' as unknown as number }],
      ['array ledger', { sentIds: [] as unknown as Set<string> }],
      ['null ledger', { sentIds: null as unknown as Set<string> }],
      ['zero timeout', { timeoutMs: 0 }],
      ['negative timeout', { timeoutMs: -5 }],
      ['nan timeout', { timeoutMs: Number.NaN }],
      ['infinite timeout', { timeoutMs: Number.POSITIVE_INFINITY }],
      ['null transport', { transport: badTransport }],
      ['send not a function', { transport: { send: 'nope' as unknown as (body: Uint8Array) => void } }],
      ['null shell', { shell: badShell }],
      ['shell without openExternal', { shell: {} as SubmitFeedbackReportInput['shell'] }],
      ['null clipboard', { clipboard: badClipboard }],
      [
        'clipboard without writeText',
        { clipboard: { readText: () => CLIPBOARD } as SubmitFeedbackReportInput['clipboard'] }
      ]
    ]
    for (const [name, patch] of patches) {
      const g = gate({ accepted: true, id: `bad-${name}`, ...patch })
      const result = await submitFeedbackReport(g.input)
      expect(result.sent, name).toBe(false)
      expect(g.bodies, name).toEqual([])
      expect(g.opens, name).toEqual([])
      expect(g.writes, name).toEqual([])
      expect(g.readClipboard(), name).toBe(CLIPBOARD)
      const text = packed([], result.preview.bytes, result.preview.sha256, result.preview.redactions)
      expectNoSecrets(text)
    }
  })

  it('accepts an empty or whitespace log once and keeps the fixture secrets out', async () => {
    for (const logText of ['', ' \n ']) {
      const g = gate({ accepted: true, id: `empty-${logText.length}`, logText })
      const sent = await submitFeedbackReport(g.input)
      expect(sent.sent).toBe(true)
      expect(sent.preview.bytes).toEqual(g.bodies[0])
      expect(sha256(g.bodies[0])).toBe(sent.preview.sha256)
      expectNoSecrets(packed(g.bodies, sent.preview.bytes, sent.preview.sha256, sent.preview.redactions))
      const again = await submitFeedbackReport(g.input)
      expect(again.sent).toBe(false)
      expect(g.bodies).toHaveLength(1)
    }
  })

  it('still drops a secret at the end of a long log and keeps the public marker', async () => {
    const marker = 'public-marker'
    const padding = 'x'.repeat(24_000)
    const logText = `${sensitiveLog(POSIX_HOME)}\n${padding}\n${marker} ${EMAIL} ${POSIX_HOME}`
    const g = gate({ accepted: true, id: 'report-long', logText })
    const sent = await submitFeedbackReport(g.input)
    const text = packed(g.bodies, sent.preview.bytes, sent.preview.sha256, sent.preview.redactions)
    expectNoSecrets(text)
    expect(text).toContain(marker)
    expect(text).toContain(KEPT)
    expect(g.bodies[0]).toEqual(sent.preview.bytes)
  })

  it('does not send a second body when the next accept brings a fresh ledger', async () => {
    const first = gate({ accepted: true, id: 'report-fresh' })
    const sent = await submitFeedbackReport(first.input)
    expect(sent.sent).toBe(true)
    const second = gate({ accepted: true, id: 'report-fresh' })
    const again = await submitFeedbackReport(second.input)
    expect(again.sent).toBe(false)
    expect(second.bodies).toEqual([])
    expect(first.bodies).toHaveLength(1)
    expect(sha256(first.bodies[0])).toBe(sent.preview.sha256)
  })

  it('sends one body when overlapping accepts use different ledgers', async () => {
    const a = gate({ accepted: true, id: 'report-cross' })
    const b = gate({ accepted: true, id: 'report-cross' })
    let calls = 0
    let release: () => void = () => {}
    const pending = new Promise<void>((resolve) => {
      release = resolve
    })
    const send = (bucket: Uint8Array[]) => (body: Uint8Array) => {
      calls += 1
      bucket.push(Uint8Array.from(body))
      return pending
    }
    a.input.transport = { send: send(a.bodies) }
    b.input.transport = { send: send(b.bodies) }
    const first = submitFeedbackReport(a.input)
    const second = submitFeedbackReport(b.input)
    expect(calls).toBe(1)
    release()
    const [left, right] = await Promise.all([first, second])
    expect(calls).toBe(1)
    expect([left.sent, right.sent].sort()).toEqual([false, true])
  })

  it('does not spend an id when the preview is declined', async () => {
    const preview = gate({ accepted: false, id: 'report-hold' })
    const held = await submitFeedbackReport(preview.input)
    expect(held.sent).toBe(false)
    const send = gate({ accepted: true, id: 'report-hold' })
    const sent = await submitFeedbackReport(send.input)
    expect(sent.sent).toBe(true)
    expect(send.bodies).toEqual([held.preview.bytes])
  })

  it('does not send an id longer than 128 characters', async () => {
    const ok = gate({ accepted: true, id: 'a'.repeat(128) })
    const sent = await submitFeedbackReport(ok.input)
    expect(sent.sent).toBe(true)
    const bad = gate({ accepted: true, id: 'a'.repeat(129) })
    const refused = await submitFeedbackReport(bad.input)
    expect(refused.sent).toBe(false)
    expect(bad.bodies).toEqual([])
  })

  it('sends the declined preview when accept arrives with a different log', async () => {
    const g = gate({ accepted: false, id: 'report-bind' })
    const held = await submitFeedbackReport(g.input)
    const snapshot = Uint8Array.from(held.preview.bytes)
    held.preview.bytes[0] ^= 0xff
    g.input.accepted = true
    g.input.logText = `level=info ${SENTENCE} ${EMAIL} ${POSIX_HOME} after-preview`
    const sent = await submitFeedbackReport(g.input)
    expect(sent.sent).toBe(true)
    expect(g.bodies).toEqual([snapshot])
    expect(sent.preview.bytes).toEqual(snapshot)
    expect(sent.preview.sha256).toBe(held.preview.sha256)
    expect(sha256(g.bodies[0])).toBe(held.preview.sha256)
    const text = packed(g.bodies, sent.preview.bytes, sent.preview.sha256, sent.preview.redactions)
    expectNoSecrets(text)
    expect(text).not.toContain('after-preview')
    expect(text).toContain(KEPT)
    expect(g.opens).toEqual([])
    expect(g.writes).toEqual([])
    expect(g.readClipboard()).toBe(CLIPBOARD)
  })

  it('sends the latest preview when a later accept carries a different log', async () => {
    const g = gate({ accepted: false, id: 'report-latest' })
    const first = await submitFeedbackReport(g.input)
    g.input.logText = 'level=info public-second'
    const second = await submitFeedbackReport(g.input)
    expect(decode(second.preview.bytes)).toContain('public-second')
    expect(sha256(second.preview.bytes)).toBe(second.preview.sha256)
    g.input.accepted = true
    g.input.logText = `level=info ${EMAIL} swapped-after-preview`
    const sent = await submitFeedbackReport(g.input)
    expect(sent.sent).toBe(true)
    expect(g.bodies).toEqual([second.preview.bytes])
    expect(sha256(g.bodies[0])).toBe(second.preview.sha256)
    expect(sha256(g.bodies[0])).not.toBe(first.preview.sha256)
    const text = packed(g.bodies, sent.preview.bytes, sent.preview.sha256, sent.preview.redactions)
    expect(text).not.toContain('swapped-after-preview')
    expect(text).not.toContain(EMAIL)
    expect(text).toContain('public-second')
    expect(g.opens).toEqual([])
    expect(g.writes).toEqual([])
  })

  it('retries a thrown send with the original preview when the log changed', async () => {
    const g = gate({ accepted: true, id: 'report-retry-bytes' })
    let calls = 0
    g.input.transport = {
      send(body) {
        calls += 1
        if (calls === 1) throw new Error('down')
        g.bodies.push(Uint8Array.from(body))
      }
    }
    const failed = await submitFeedbackReport(g.input)
    expect(failed.sent).toBe(false)
    g.input.logText = `level=info ${EMAIL} replaced-after-failure`
    const sent = await submitFeedbackReport(g.input)
    expect(sent.sent).toBe(true)
    expect(calls).toBe(2)
    expect(g.bodies).toEqual([failed.preview.bytes])
    expect(sha256(g.bodies[0])).toBe(failed.preview.sha256)
    expect(decode(g.bodies[0])).not.toContain('replaced-after-failure')
    expectNoSecrets(packed(g.bodies, sent.preview.bytes, sent.preview.sha256, sent.preview.redactions))
    expect(g.opens).toEqual([])
    expect(g.writes).toEqual([])
  })

  it('does not let a different id reuse another report preview', async () => {
    const g = gate({ accepted: false, id: 'report-slot-a' })
    const previewA = await submitFeedbackReport(g.input)
    g.input.id = 'report-slot-b'
    g.input.accepted = true
    g.input.logText = 'level=info only-b'
    const sent = await submitFeedbackReport(g.input)
    expect(sent.sent).toBe(true)
    expect(decode(g.bodies[0])).toContain('only-b')
    expect(decode(g.bodies[0])).not.toContain(SENTENCE)
    expect(sha256(g.bodies[0])).toBe(sent.preview.sha256)
    expect(sha256(g.bodies[0])).not.toBe(previewA.preview.sha256)
    expectNoSecrets(decode(g.bodies[0]))
  })

  it('keeps the preview bytes when the transport mutates the body it received', async () => {
    const g = gate({ accepted: true, id: 'report-mutate' })
    g.input.transport = {
      send(body) {
        body[0] ^= 0xff
        g.bodies.push(Uint8Array.from(body))
      }
    }
    const sent = await submitFeedbackReport(g.input)
    expect(sent.sent).toBe(true)
    expect(sha256(sent.preview.bytes)).toBe(sent.preview.sha256)
    expect(sha256(g.bodies[0])).not.toBe(sent.preview.sha256)
    expect(g.opens).toEqual([])
    expect(g.writes).toEqual([])
    expect(g.readClipboard()).toBe(CLIPBOARD)
  })

  it('sends one body when send re-enters the same id', async () => {
    const g = gate({ accepted: true, id: 'report-reenter' })
    let calls = 0
    let nested = Promise.resolve({ sent: false })
    g.input.transport = {
      send(body) {
        calls += 1
        g.bodies.push(Uint8Array.from(body))
        if (calls === 1) nested = submitFeedbackReport(g.input)
      }
    }
    const sent = await submitFeedbackReport(g.input)
    const inner = await nested
    expect(sent.sent).toBe(true)
    expect(inner.sent).toBe(false)
    expect(calls).toBe(1)
    expect(g.bodies).toHaveLength(1)
    expect(sha256(g.bodies[0])).toBe(sent.preview.sha256)
    expectNoSecrets(decode(g.bodies[0]))
  })

  it('sends one body for each id when two accepts overlap', async () => {
    const a = gate({ accepted: true, id: 'report-race-a' })
    const b = gate({ accepted: true, id: 'report-race-b', logText: 'level=info public-b' })
    let releaseA: () => void = () => {}
    let releaseB: () => void = () => {}
    const pendingA = new Promise<void>((resolve) => {
      releaseA = resolve
    })
    const pendingB = new Promise<void>((resolve) => {
      releaseB = resolve
    })
    a.input.transport = {
      send(body) {
        a.bodies.push(Uint8Array.from(body))
        return pendingA
      }
    }
    b.input.transport = {
      send(body) {
        b.bodies.push(Uint8Array.from(body))
        return pendingB
      }
    }
    const first = submitFeedbackReport(a.input)
    const second = submitFeedbackReport(b.input)
    expect(a.bodies).toHaveLength(1)
    expect(b.bodies).toHaveLength(1)
    releaseA()
    releaseB()
    const [left, right] = await Promise.all([first, second])
    expect(left.sent).toBe(true)
    expect(right.sent).toBe(true)
    expect(sha256(a.bodies[0])).toBe(left.preview.sha256)
    expect(sha256(b.bodies[0])).toBe(right.preview.sha256)
    expect(decode(b.bodies[0])).toContain('public-b')
    expectNoSecrets(decode(a.bodies[0]))
    expectNoSecrets(decode(b.bodies[0]))
    expect(a.opens).toEqual([])
    expect(b.writes).toEqual([])
  })

  it('drops a forward-slash Windows home and a POSIX /home segment', async () => {
    const cases = ['C:/Users/fixture-user/notes', '/home/fixture-user/notes']
    for (const home of cases) {
      const g = gate({ accepted: true, id: `report-home-${home.length}`, logText: `level=info ${EMAIL} ${home}` })
      const sent = await submitFeedbackReport(g.input)
      const text = packed(g.bodies, sent.preview.bytes, sent.preview.sha256, sent.preview.redactions)
      expectNoSecrets(text)
      expect(text).not.toContain(home)
      expect(text).toContain('level=info')
      expect(sent.preview.redactions).toBeGreaterThan(0)
      expect(sha256(g.bodies[0])).toBe(sent.preview.sha256)
    }
  })

  it('drops an email and a home segment from a malformed JSON line', async () => {
    const g = gate({
      accepted: true,
      id: 'report-bad-json',
      logText: `{not-json ${EMAIL} ${POSIX_HOME} ${WIN_HOME}`
    })
    const sent = await submitFeedbackReport(g.input)
    const text = packed(g.bodies, sent.preview.bytes, sent.preview.sha256, sent.preview.redactions)
    expectNoSecrets(text)
    expect(text).toContain('{not-json')
    expect(sent.preview.redactions).toBeGreaterThan(0)
    expect(g.bodies[0]).toEqual(sent.preview.bytes)
  })

  it('sends when no timeout is given and the transport resolves', async () => {
    const g = gate({ accepted: true, id: 'report-default-timeout' })
    delete g.input.timeoutMs
    const sent = await submitFeedbackReport(g.input)
    expect(sent.sent).toBe(true)
    expect(g.bodies).toEqual([sent.preview.bytes])
    expect(sha256(g.bodies[0])).toBe(sent.preview.sha256)
    expectNoSecrets(packed(g.bodies, sent.preview.bytes, sent.preview.sha256, sent.preview.redactions))
    expect(g.opens).toEqual([])
    expect(g.writes).toEqual([])
  })

  it('treats a padded 128-character id as the same report', async () => {
    const id = 'b'.repeat(128)
    const g = gate({ accepted: true, id: ` ${id} ` })
    const sent = await submitFeedbackReport(g.input)
    expect(sent.sent).toBe(true)
    g.input.id = id
    const again = await submitFeedbackReport(g.input)
    expect(again.sent).toBe(false)
    expect(g.bodies).toHaveLength(1)
    expect(sha256(g.bodies[0])).toBe(sent.preview.sha256)
  })

  it('does not import electron, touch the shell or clipboard, or call the network', () => {
    const source = readModuleSource(__dirname, './submit-feedback-report').text
    expect(source).not.toMatch(/from 'electron'/)
    expect(source).not.toMatch(/node:https?|node:net/)
    expect(source).not.toMatch(/\bfetch\s*\(/)
    expect(source).not.toMatch(/\.openExternal\s*\(/)
    expect(source).not.toMatch(/\.writeText\s*\(/)
    expect(source).not.toMatch(/\.readText\s*\(/)
    expect(source).not.toMatch(/\bconsole\./)
  })

  it('does not send when the argument is missing', async () => {
    const missing = undefined as unknown as SubmitFeedbackReportInput
    const result = await submitFeedbackReport(missing)
    expect(result.sent).toBe(false)
    expectNoSecrets(decode(result.preview.bytes))
  })
})
