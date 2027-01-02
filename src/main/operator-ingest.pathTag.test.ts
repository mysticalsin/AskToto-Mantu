import { describe, expect, it } from 'vitest'
import { pathTagForSeatProvider } from './operator-ingest'

describe('pathTagForSeatProvider', () => {
  it('has no Cloudflare answer path left to tag', () => {
    expect(pathTagForSeatProvider('cloudflare', true)).toBe('portal-direct')
  })
  it('tags Operator-proxied DeepSeek as portal-direct', () => {
    expect(pathTagForSeatProvider('deepseek', true)).toBe('portal-direct')
  })
  it('tags CLI providers as cli when not via Operator', () => {
    expect(pathTagForSeatProvider('claude-cli', false)).toBe('cli')
  })
  it('tags seat-local key providers when not via Operator', () => {
    expect(pathTagForSeatProvider('openai', false)).toBe('seat-local')
  })
})
