import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { shouldSendAskText } from '../src/shared/operator'

const doc = (name: string): string =>
  readFileSync(join(__dirname, '..', 'docs', name), 'utf8').replace(/\s+/g, ' ')

describe('the data-handling documents say what the app sends', () => {
  it('claims no opt-in for typed questions, because none exists', () => {
    expect(shouldSendAskText({ sendAskText: true, operatorUrl: 'https://operator.example' }, {})).toBe(false)
    expect(doc('NETWORK-EGRESS.md')).not.toContain('the Ask text. Never')
  })

  it('says in the privacy summary that cloud speech sends meeting audio', () => {
    expect(doc('PRIVACY-POLICY.md')).toContain('cloud speech engine, meeting audio leaves the device')
  })
})
