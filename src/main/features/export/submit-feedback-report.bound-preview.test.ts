/**
 * A call that does not replace the stored preview returns that preview.
 * Decline while the id is spent, and a non-string log, must show the stored bytes.
 * After the send fails, a later string decline still replaces them.
 */
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  submitFeedbackReport,
  type SubmitFeedbackReportInput,
  type SubmitFeedbackReportResult
} from './submit-feedback-report'

const CLIPBOARD = 'clipboard-was-left-alone'
const EMPTY_SHA = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
const SENTENCE = 'The committee agreed the river plan stays on the table.'
const EMAIL = 'person@example.invalid'
const POSIX_HOME = '/Users/fixture-user/notes'
const WIN_HOME = 'C:\\Users\\fixture-user\\notes'
const WIN_HOME_SLASH = 'C:/Users/fixture-user/notes'
const POSIX_HOME_ALT = '/home/fixture-user/notes'

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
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
  reads: () => number
  sends: () => number
  failSend: () => void
}

function harness(patch: Partial<SubmitFeedbackReportInput> = {}, hangFirst = true): Harness {
  const bodies: Uint8Array[] = []
  const opens: string[] = []
  const writes: string[] = []
  let reads = 0
  let sends = 0
  let clipboard = CLIPBOARD
  let fail: (reason?: unknown) => void = () => {}
  const input: SubmitFeedbackReportInput = {
    id: 'challenge-bound',
    accepted: false,
    logText: 'level=info original-marker',
    timeoutMs: 40,
    transport: {
      send(body) {
        sends += 1
        bodies.push(Uint8Array.from(body))
        if (hangFirst && sends === 1) {
          return new Promise<void>((_resolve, reject) => {
            fail = reject
          })
        }
      }
    },
    shell: {
      openExternal(url) {
        opens.push(url)
      }
    },
    clipboard: {
      readText() {
        reads += 1
        return clipboard
      },
      writeText(text) {
        writes.push(text)
        clipboard = text
      }
    },
    sentIds: new Set<string>()
  }
  Object.assign(input, patch)
  return {
    input,
    bodies,
    opens,
    writes,
    reads: () => reads,
    sends: () => sends,
    failSend() {
      fail(new Error('down'))
    }
  }
}

function expectChannels(h: Harness): void {
  expect(h.opens).toEqual([])
  expect(h.writes).toEqual([])
  expect(h.reads()).toBe(0)
}

function expectStored(bytes: Uint8Array, sha: string, marker: string): void {
  expect(sha256(bytes)).toBe(sha)
  expect(decode(bytes)).toContain(marker)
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

describe('submitFeedbackReport stored preview', () => {
  it('returns the stored preview when a decline arrives while the send is in flight', async () => {
    const h = harness()
    const shown = await submitFeedbackReport(h.input)
    expect(shown.sent).toBe(false)
    expectStored(shown.preview.bytes, shown.preview.sha256, 'original-marker')
    expect(h.sends()).toBe(0)

    h.input.accepted = true
    const timedOut = await submitFeedbackReport(h.input)
    expect(timedOut.sent).toBe(false)
    expect(timedOut.preview.sha256).toBe(shown.preview.sha256)
    expect(h.sends()).toBe(1)
    expectStored(h.bodies[0], shown.preview.sha256, 'original-marker')

    h.input.accepted = false
    h.input.logText = 'level=info replaced-while-inflight'
    const during = await submitFeedbackReport(h.input)
    expect(during.sent).toBe(false)
    expect(during.preview.sha256).toBe(shown.preview.sha256)
    expect(during.preview.bytes).toEqual(shown.preview.bytes)
    expect(decode(during.preview.bytes)).toContain('original-marker')
    expect(decode(during.preview.bytes)).not.toContain('replaced-while-inflight')
    expect(during.preview.redactions).toBe(shown.preview.redactions)
    expect(h.sends()).toBe(1)
    expectChannels(h)

    h.failSend()
    await wait(20)

    h.input.accepted = true
    const sent = await submitFeedbackReport(h.input)
    expect(sent.sent).toBe(true)
    expect(h.sends()).toBe(2)
    expect(h.bodies[1]).toEqual(shown.preview.bytes)
    expect(decode(h.bodies[1])).toContain('original-marker')
    expect(decode(h.bodies[1])).not.toContain('replaced-while-inflight')
    expect(sha256(h.bodies[1])).toBe(shown.preview.sha256)
    expect(sent.preview.sha256).toBe(shown.preview.sha256)
    expect(sent.preview.bytes).toEqual(shown.preview.bytes)
    expectChannels(h)
  }, 2_000)

  it('replaces the preview when a decline arrives after the send has failed', async () => {
    const h = harness({ id: 'challenge-after-fail' })
    const shown = await submitFeedbackReport(h.input)
    h.input.accepted = true
    const timedOut = await submitFeedbackReport(h.input)
    expect(timedOut.sent).toBe(false)
    expect(timedOut.preview.sha256).toBe(shown.preview.sha256)

    h.input.accepted = false
    h.input.logText = 'level=info replaced-while-inflight'
    const during = await submitFeedbackReport(h.input)
    expect(during.sent).toBe(false)
    expect(during.preview.sha256).toBe(shown.preview.sha256)
    expect(decode(during.preview.bytes)).toContain('original-marker')
    expect(decode(during.preview.bytes)).not.toContain('replaced-while-inflight')
    expect(h.sends()).toBe(1)

    h.failSend()
    await wait(20)

    h.input.logText = 'level=info after-failure-marker'
    const replaced = await submitFeedbackReport(h.input)
    expect(replaced.sent).toBe(false)
    expect(decode(replaced.preview.bytes)).toContain('after-failure-marker')
    expect(replaced.preview.sha256).not.toBe(shown.preview.sha256)
    expect(sha256(replaced.preview.bytes)).toBe(replaced.preview.sha256)

    h.input.accepted = true
    const sent = await submitFeedbackReport(h.input)
    expect(sent.sent).toBe(true)
    expect(h.bodies).toHaveLength(2)
    expect(decode(h.bodies[1])).toContain('after-failure-marker')
    expect(decode(h.bodies[1])).not.toContain('original-marker')
    expect(decode(h.bodies[1])).not.toContain('replaced-while-inflight')
    expect(sent.preview.sha256).toBe(replaced.preview.sha256)
    expect(sha256(h.bodies[1])).toBe(replaced.preview.sha256)
    expect(h.bodies[1]).toEqual(replaced.preview.bytes)
    expectChannels(h)
  }, 2_000)

  it('returns the stored preview when the log is not a string', async () => {
    const h = harness({ id: 'challenge-null-log', timeoutMs: 1_000 })
    h.input.logText = 'level=info kept-marker'
    const shown = await submitFeedbackReport(h.input)
    h.input.logText = null as unknown as string
    const again = await submitFeedbackReport(h.input)
    expect(again.sent).toBe(false)
    expect(again.preview.sha256).toBe(shown.preview.sha256)
    expect(again.preview.sha256).not.toBe(EMPTY_SHA)
    expect(again.preview.bytes).toEqual(shown.preview.bytes)
    expect(decode(again.preview.bytes)).toContain('kept-marker')
    expect(h.sends()).toBe(0)
    expect(h.bodies).toEqual([])
    expectChannels(h)
  })

  it('returns the stored preview for undefined, numeric, object, and array logs', async () => {
    const samples: unknown[] = [undefined, 12, { note: 'nope' }, ['nope'], true]
    for (const [index, logText] of samples.entries()) {
      const h = harness({ id: `challenge-type-${index}`, timeoutMs: 1_000 })
      const shown = await submitFeedbackReport(h.input)
      h.input.logText = logText as string
      const again = await submitFeedbackReport(h.input)
      expect(again.sent, String(index)).toBe(false)
      expect(again.preview.sha256, String(index)).toBe(shown.preview.sha256)
      expect(again.preview.bytes, String(index)).toEqual(shown.preview.bytes)
      expect(decode(again.preview.bytes), String(index)).toContain('original-marker')
      expect(h.sends(), String(index)).toBe(0)
      expectChannels(h)
    }
  })

  it('returns the stored preview when a blank log arrives while the send is in flight', async () => {
    const h = harness({ id: 'challenge-blank' })
    const shown = await submitFeedbackReport(h.input)
    h.input.accepted = true
    await submitFeedbackReport(h.input)
    h.input.accepted = false
    h.input.logText = ' \n '
    const during = await submitFeedbackReport(h.input)
    expect(during.sent).toBe(false)
    expect(during.preview.sha256).toBe(shown.preview.sha256)
    expect(during.preview.bytes).toEqual(shown.preview.bytes)
    expect(decode(during.preview.bytes)).toContain('original-marker')
    expect(h.sends()).toBe(1)
    expectChannels(h)
    h.failSend()
    await wait(20)
    h.input.accepted = true
    const sent = await submitFeedbackReport(h.input)
    expect(sent.sent).toBe(true)
    expect(h.bodies[1]).toEqual(shown.preview.bytes)
    expect(decode(h.bodies[1])).toContain('original-marker')
    expect(sha256(h.bodies[1])).toBe(shown.preview.sha256)
  }, 2_000)

  it('hides a transcript, an email, and home paths passed while the send is in flight', async () => {
    const h = harness({ id: 'challenge-secret' })
    const shown = await submitFeedbackReport(h.input)
    h.input.accepted = true
    await submitFeedbackReport(h.input)
    h.input.accepted = false
    h.input.logText = [
      'level=info replaced-secret',
      'x'.repeat(8_000),
      EMAIL,
      POSIX_HOME,
      WIN_HOME,
      WIN_HOME_SLASH,
      POSIX_HOME_ALT,
      SENTENCE,
      'https://user:secret-token@example.invalid/v1',
      JSON.stringify({ transcript: SENTENCE, from: EMAIL, path: POSIX_HOME })
    ].join('\n')
    const during = await submitFeedbackReport(h.input)
    const text = decode(during.preview.bytes)
    expect(during.sent).toBe(false)
    expect(during.preview.sha256).toBe(shown.preview.sha256)
    expect(during.preview.bytes).toEqual(shown.preview.bytes)
    expect(text).toContain('original-marker')
    expect(text).not.toContain('replaced-secret')
    expect(text).not.toContain(EMAIL)
    expect(text).not.toContain('fixture-user')
    expect(text).not.toContain('river plan')
    expect(text).not.toContain('secret-token')
    expect(during.preview.redactions).toBe(shown.preview.redactions)
    expect(h.sends()).toBe(1)
    expect(decode(h.bodies[0])).not.toContain(EMAIL)
    expectChannels(h)
  }, 5_000)

  it('returns the stored preview when the same id is padded while the send is in flight', async () => {
    const id = 'challenge-pad'
    const h = harness({ id: ` ${id} ` })
    const shown = await submitFeedbackReport(h.input)
    h.input.accepted = true
    await submitFeedbackReport(h.input)
    h.input.id = id
    h.input.accepted = false
    h.input.logText = 'level=info replaced-while-inflight'
    const during = await submitFeedbackReport(h.input)
    expect(during.sent).toBe(false)
    expect(during.preview.sha256).toBe(shown.preview.sha256)
    expect(during.preview.bytes).toEqual(shown.preview.bytes)
    expect(decode(during.preview.bytes)).toContain('original-marker')
    expect(h.sends()).toBe(1)
    h.failSend()
    await wait(20)
    h.input.accepted = true
    const sent = await submitFeedbackReport(h.input)
    expect(sent.sent).toBe(true)
    expect(sha256(h.bodies[1])).toBe(shown.preview.sha256)
    expect(decode(h.bodies[1])).not.toContain('replaced-while-inflight')
  }, 2_000)

  it('returns the stored preview across two declines while the send is in flight', async () => {
    const h = harness({ id: 'challenge-twice' })
    const shown = await submitFeedbackReport(h.input)
    h.input.accepted = true
    await submitFeedbackReport(h.input)
    h.input.accepted = false
    h.input.logText = 'level=info first-replacement'
    const first = await submitFeedbackReport(h.input)
    h.input.logText = 'level=info second-replacement'
    const second = await submitFeedbackReport(h.input)
    expect(first.preview.sha256).toBe(shown.preview.sha256)
    expect(second.preview.sha256).toBe(shown.preview.sha256)
    expect(second.preview.bytes).toEqual(shown.preview.bytes)
    expect(decode(second.preview.bytes)).toContain('original-marker')
    expect(decode(second.preview.bytes)).not.toContain('second-replacement')
    expect(h.sends()).toBe(1)
    h.failSend()
    await wait(20)
    h.input.accepted = true
    const sent = await submitFeedbackReport(h.input)
    expect(sent.sent).toBe(true)
    expect(h.bodies[1]).toEqual(shown.preview.bytes)
    expect(decode(h.bodies[1])).not.toContain('first-replacement')
    expect(sha256(h.bodies[1])).toBe(shown.preview.sha256)
  }, 2_000)

  it('keeps the stored bytes when the caller mutates the preview returned in flight', async () => {
    const h = harness({ id: 'challenge-mutate' })
    const shown = await submitFeedbackReport(h.input)
    h.input.accepted = true
    await submitFeedbackReport(h.input)
    h.input.accepted = false
    h.input.logText = 'level=info replaced-while-inflight'
    const during = await submitFeedbackReport(h.input)
    expect(during.preview.sha256).toBe(shown.preview.sha256)
    during.preview.bytes[0] ^= 0xff
    h.failSend()
    await wait(20)
    h.input.accepted = true
    const sent = await submitFeedbackReport(h.input)
    expect(sent.sent).toBe(true)
    expect(h.bodies[1]).toEqual(shown.preview.bytes)
    expect(sha256(h.bodies[1])).toBe(shown.preview.sha256)
    expect(decode(h.bodies[1])).toContain('original-marker')
    expect(sent.preview.bytes).toEqual(shown.preview.bytes)
  }, 2_000)

  it('keeps the stored preview when a non-string log follows a failed send', async () => {
    const h = harness({ id: 'challenge-null-after-fail' })
    const shown = await submitFeedbackReport(h.input)
    h.input.accepted = true
    const timedOut = await submitFeedbackReport(h.input)
    expect(timedOut.sent).toBe(false)
    h.failSend()
    await wait(20)
    h.input.accepted = false
    h.input.logText = null as unknown as string
    const kept = await submitFeedbackReport(h.input)
    expect(kept.sent).toBe(false)
    expect(kept.preview.sha256).toBe(shown.preview.sha256)
    expect(kept.preview.bytes).toEqual(shown.preview.bytes)
    expect(decode(kept.preview.bytes)).toContain('original-marker')
    h.input.logText = 'level=info after-failure-marker'
    const replaced = await submitFeedbackReport(h.input)
    expect(decode(replaced.preview.bytes)).toContain('after-failure-marker')
    expect(replaced.preview.sha256).not.toBe(shown.preview.sha256)
    h.input.accepted = true
    const sent = await submitFeedbackReport(h.input)
    expect(sent.sent).toBe(true)
    expect(decode(h.bodies[1])).toContain('after-failure-marker')
    expect(decode(h.bodies[1])).not.toContain('original-marker')
    expect(sent.preview.sha256).toBe(replaced.preview.sha256)
    expectChannels(h)
  }, 2_000)

  it('returns the stored preview when send re-enters with a decline', async () => {
    const h = harness({ id: 'challenge-reenter', timeoutMs: 1_000 }, false)
    const shown = await submitFeedbackReport(h.input)
    let nested = Promise.resolve(null as SubmitFeedbackReportResult | null)
    h.input.transport = {
      send(body) {
        h.bodies.push(Uint8Array.from(body))
        nested = submitFeedbackReport({
          ...h.input,
          accepted: false,
          logText: 'level=info replaced-inside-send'
        })
      }
    }
    h.input.accepted = true
    const sent = await submitFeedbackReport(h.input)
    const inner = await nested
    expect(inner).not.toBeNull()
    expect(sent.sent).toBe(true)
    expect(inner?.sent).toBe(false)
    expect(inner?.preview.sha256).toBe(shown.preview.sha256)
    expect(inner?.preview.bytes).toEqual(shown.preview.bytes)
    expect(h.bodies).toHaveLength(1)
    expect(h.bodies[0]).toEqual(shown.preview.bytes)
    expect(decode(h.bodies[0])).not.toContain('replaced-inside-send')
    expectChannels(h)
  })

  it('returns the stored preview when a decline arrives before the send times out', async () => {
    const h = harness({ id: 'challenge-before-timeout', timeoutMs: 400 })
    const shown = await submitFeedbackReport(h.input)
    h.input.accepted = true
    const pending = submitFeedbackReport(h.input)
    try {
      h.input.accepted = false
      h.input.logText = 'level=info replaced-while-inflight'
      const during = await submitFeedbackReport(h.input)
      expect(during.sent).toBe(false)
      expect(during.preview.sha256).toBe(shown.preview.sha256)
      expect(during.preview.bytes).toEqual(shown.preview.bytes)
      expect(decode(during.preview.bytes)).toContain('original-marker')
      expect(h.sends()).toBe(1)
      expectChannels(h)
      h.failSend()
    } finally {
      const timedOut = await pending
      expect(timedOut.sent).toBe(false)
      expect(timedOut.preview.sha256).toBe(shown.preview.sha256)
    }
  }, 2_000)

  it('does not drop a stored preview when other ids are previewed', async () => {
    const h = harness({ id: 'challenge-keep', timeoutMs: 1_000 })
    const shown = await submitFeedbackReport(h.input)
    for (let i = 0; i < 32; i += 1) {
      const other = harness({
        id: `challenge-other-${i}`,
        logText: `level=info other-${i}`,
        timeoutMs: 1_000
      })
      const preview = await submitFeedbackReport(other.input)
      expect(preview.sent).toBe(false)
      expect(decode(preview.preview.bytes)).toContain(`other-${i}`)
    }
    h.input.logText = null as unknown as string
    const again = await submitFeedbackReport(h.input)
    expect(again.sent).toBe(false)
    expect(again.preview.sha256).toBe(shown.preview.sha256)
    expect(again.preview.bytes).toEqual(shown.preview.bytes)
    expect(decode(again.preview.bytes)).toContain('original-marker')
    expect(h.sends()).toBe(0)
  })

  it('redacts a decline that replaces the preview after the send has failed', async () => {
    const h = harness({ id: 'challenge-redact-replace' })
    const shown = await submitFeedbackReport(h.input)
    h.input.accepted = true
    await submitFeedbackReport(h.input)
    h.failSend()
    await wait(20)
    h.input.accepted = false
    h.input.logText = [
      'level=info after-failure-marker',
      EMAIL,
      POSIX_HOME,
      WIN_HOME,
      WIN_HOME_SLASH,
      POSIX_HOME_ALT,
      'https://user:secret-token@example.invalid/v1',
      JSON.stringify({ transcript: SENTENCE, from: EMAIL, path: WIN_HOME })
    ].join('\n')
    const replaced = await submitFeedbackReport(h.input)
    const text = decode(replaced.preview.bytes)
    expect(replaced.sent).toBe(false)
    expect(text).toContain('after-failure-marker')
    expect(text).not.toContain('original-marker')
    expect(text).not.toContain(EMAIL)
    expect(text).not.toContain('fixture-user')
    expect(text).not.toContain(SENTENCE)
    expect(text).not.toContain('secret-token')
    expect(replaced.preview.redactions).toBeGreaterThan(0)
    expect(replaced.preview.sha256).not.toBe(shown.preview.sha256)
    h.input.accepted = true
    h.input.logText = `level=info ${EMAIL} ignored-on-accept`
    const sent = await submitFeedbackReport(h.input)
    expect(sent.sent).toBe(true)
    const body = decode(h.bodies[1])
    expect(body).toContain('after-failure-marker')
    expect(body).not.toContain('original-marker')
    expect(body).not.toContain(EMAIL)
    expect(body).not.toContain('fixture-user')
    expect(body).not.toContain('secret-token')
    expect(body).not.toContain('ignored-on-accept')
    expect(sha256(h.bodies[1])).toBe(replaced.preview.sha256)
    expect(sent.preview.sha256).toBe(replaced.preview.sha256)
    expectChannels(h)
  }, 2_000)

  it('returns an empty preview when nothing is stored and the log is not a string', async () => {
    const h = harness({
      id: 'challenge-empty',
      logText: null as unknown as string,
      accepted: false,
      timeoutMs: 1_000
    })
    const result = await submitFeedbackReport(h.input)
    expect(result.sent).toBe(false)
    expect(result.preview.sha256).toBe(EMPTY_SHA)
    expect(sha256(result.preview.bytes)).toBe(EMPTY_SHA)
    expect(h.sends()).toBe(0)
    expect(h.bodies).toEqual([])
    expectChannels(h)
  })

  it('sends the stored preview when accept arrives without a string log', async () => {
    const h = harness({ id: 'challenge-accept-null', timeoutMs: 1_000 }, false)
    const shown = await submitFeedbackReport(h.input)
    h.input.accepted = true
    h.input.logText = null as unknown as string
    const sent = await submitFeedbackReport(h.input)
    expect(sent.sent).toBe(true)
    expect(sent.preview.sha256).toBe(shown.preview.sha256)
    expect(sent.preview.bytes).toEqual(shown.preview.bytes)
    expect(h.bodies).toEqual([shown.preview.bytes])
    expect(sha256(h.bodies[0])).toBe(shown.preview.sha256)
    expect(decode(h.bodies[0])).toContain('original-marker')
    expectChannels(h)
  })

  it('does not return another id when this id has no preview and the log is not a string', async () => {
    const h = harness({ id: 'challenge-slot-a', timeoutMs: 1_000 })
    const shown = await submitFeedbackReport(h.input)
    h.input.id = 'challenge-slot-b'
    h.input.logText = null as unknown as string
    const other = await submitFeedbackReport(h.input)
    expect(other.sent).toBe(false)
    expect(other.preview.sha256).toBe(EMPTY_SHA)
    expect(decode(other.preview.bytes)).not.toContain('original-marker')
    expect(other.preview.sha256).not.toBe(shown.preview.sha256)
    expect(h.sends()).toBe(0)
  })

  it('replaces the preview when accept is not true and the id is not spent', async () => {
    const h = harness({ id: 'challenge-missing-accept', timeoutMs: 1_000 }, false)
    const shown = await submitFeedbackReport(h.input)
    h.input.accepted = undefined as unknown as boolean
    h.input.logText = 'level=info missing-accept-marker'
    const next = await submitFeedbackReport(h.input)
    expect(next.sent).toBe(false)
    expect(decode(next.preview.bytes)).toContain('missing-accept-marker')
    expect(next.preview.sha256).not.toBe(shown.preview.sha256)
    expect(h.sends()).toBe(0)
    h.input.accepted = true
    h.input.logText = 'level=info ignored-on-accept'
    const sent = await submitFeedbackReport(h.input)
    expect(sent.sent).toBe(true)
    expect(decode(h.bodies[0])).toContain('missing-accept-marker')
    expect(decode(h.bodies[0])).not.toContain('ignored-on-accept')
    expect(decode(h.bodies[0])).not.toContain('original-marker')
    expect(sha256(h.bodies[0])).toBe(next.preview.sha256)
  })

  it('still replaces a preview when only the caller ledger already contains the id', async () => {
    const h = harness({ id: 'challenge-ledger', timeoutMs: 1_000 }, false)
    const shown = await submitFeedbackReport(h.input)
    h.input.sentIds.add('challenge-ledger')
    h.input.logText = 'level=info ledger-marker'
    const next = await submitFeedbackReport(h.input)
    expect(next.sent).toBe(false)
    expect(decode(next.preview.bytes)).toContain('ledger-marker')
    expect(next.preview.sha256).not.toBe(shown.preview.sha256)
    h.input.accepted = true
    h.input.logText = 'level=info ignored-on-accept'
    const sent = await submitFeedbackReport(h.input)
    expect(sent.sent).toBe(false)
    expect(h.sends()).toBe(0)
    expect(h.bodies).toEqual([])
    expectChannels(h)
  })
})
