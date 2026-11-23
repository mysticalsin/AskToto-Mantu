import { describe, expect, it, vi } from 'vitest'
import { buildProductReport, canSendReport, sendProductReport } from './product-report'

const bug = {
  kind: 'bug' as const,
  title: 'Window closed',
  body: 'It closed while I was listening.',
  note: 'Once.',
  transcript: 'the meeting said the secret number',
  recording: 'call.wav',
  credential: 'pat-secret-value',
  token: 'ghp-secret-value',
  authorization: 'Bearer abcdefghijklmnop',
  diagnostic: {
    version: '2.12.0',
    os: 'darwin',
    lines: ['boot ok', 'Authorization: Bearer abcdefghijklmnop', 'transcript: the meeting said hello']
  }
}

describe('product reports', () => {
  it('does not send an empty form', async () => {
    const fetchImpl = vi.fn()
    expect(canSendReport({ kind: 'bug', title: '', body: 'Something broke' })).toBe(false)
    expect(canSendReport({ kind: 'feature', title: 'Shorter notes', body: '   ' })).toBe(false)
    const result = await sendProductReport(
      { kind: 'bug', title: ' ', body: ' ' },
      { intakeUrl: 'https://intake.example.test/reports', fetchImpl }
    )
    expect(result.ok).toBe(false)
    expect(result.sent).toBe(false)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('does not report success when no intake URL is configured', async () => {
    const fetchImpl = vi.fn()
    const result = await sendProductReport(
      { kind: 'feature', title: 'Darker cards', body: 'The settings cards are hard to scan.' },
      { intakeUrl: '   ', fetchImpl }
    )
    expect(result.ok).toBe(false)
    expect(result.sent).toBe(false)
    expect(result.message.toLowerCase()).toContain('not sent')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('builds a bug payload with a redacted diagnostic and no transcript-shaped fields', () => {
    const payload = buildProductReport(bug)
    expect(payload.kind).toBe('bug')
    expect(payload.log).toEqual({
      version: '2.12.0',
      os: 'darwin',
      lines: ['boot ok']
    })
    for (const key of ['transcript', 'recording', 'credential', 'token', 'authorization']) {
      expect(payload).not.toHaveProperty(key)
    }
    expect(JSON.stringify(payload)).not.toMatch(/Bearer|transcript:|recording|pat-secret|ghp-secret/i)
  })
})
