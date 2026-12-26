import { describe, expect, it } from 'vitest'
import { failoverLine, limitReason } from './failover-line'

const FROM = 'Codex · OpenAI CLI'
const TO = 'Claude Code · CLI'

describe('failoverLine', () => {
  const now = new Date(2026, 10, 15, 9, 0).getTime()

  it('a usage limit on a later day names the date', () => {
    const until = new Date(2026, 11, 14, 17, 33).getTime()
    expect(failoverLine(FROM, TO, limitReason(until), now)).toBe(
      'Codex · OpenAI CLI usage limit reached; using Claude Code · CLI until Dec 14.'
    )
  })

  it('a usage limit that resets today names the time', () => {
    const until = new Date(2026, 10, 15, 17, 33).getTime()
    expect(failoverLine(FROM, TO, limitReason(until), now)).toBe(
      'Codex · OpenAI CLI usage limit reached; using Claude Code · CLI until 5:33 PM.'
    )
  })

  it('writes noon and midnight hours on a 12 hour clock', () => {
    const noon = new Date(2026, 10, 15, 12, 5).getTime()
    expect(failoverLine(FROM, TO, limitReason(noon), now)).toContain('until 12:05 PM.')
    const midnight = new Date(2026, 10, 15, 0, 7).getTime()
    expect(failoverLine(FROM, TO, limitReason(midnight), new Date(2026, 10, 15, 0, 1).getTime())).toContain(
      'until 12:07 AM.'
    )
  })

  it('never prints an em dash', () => {
    const until = new Date(2026, 11, 14, 17, 33).getTime()
    expect(failoverLine(FROM, TO, limitReason(until), now)).not.toMatch(/—/)
  })

  it('exhausted and failover keep the existing text', () => {
    expect(failoverLine(FROM, TO, 'exhausted', now)).toBe(
      'Switched from Codex · OpenAI CLI to Claude Code · CLI (quota).'
    )
    expect(failoverLine(FROM, TO, 'failover', now)).toBe('Switched from Codex · OpenAI CLI to Claude Code · CLI.')
  })

  it('a malformed limit reason keeps the existing text', () => {
    expect(failoverLine(FROM, TO, 'limit:soon', now)).toBe('Switched from Codex · OpenAI CLI to Claude Code · CLI.')
  })
})
