import { beforeEach, describe, expect, it } from 'vitest'
import { noteCliProbe, resetCliProbeMemory } from './cli-limit-park'
import { isCoolingDown, recordExhausted, resetAllProviderHealth } from './provider-health'

const HOUR = 60 * 60 * 1000
const now = new Date(2026, 10, 15, 9, 0).getTime()
const status = (email: string) => `{"loggedIn":true,"email":"${email}"}`

beforeEach(() => {
  resetAllProviderHealth()
  resetCliProbeMemory()
})

describe('re-probing a parked CLI (zero-token session check)', () => {
  it('a probe that finds the login capped parks it, and a later live probe unparks that probe-made park', () => {
    noteCliProbe('claude-cli', 'weekly-limit', `${status('a@x.test')} weekly usage limit reached`, now)
    expect(isCoolingDown('claude-cli', now + HOUR)).toBe(true)
    noteCliProbe('claude-cli', 'live', status('a@x.test'), now + 2 * HOUR)
    expect(isCoolingDown('claude-cli', now + 2 * HOUR)).toBe(false)
  })

  it('a park made by a real failed ask is kept on a login-only live probe (it cannot see the cap)', () => {
    recordExhausted('claude-cli', 'usage-cap', { resetAt: now + 20 * HOUR }, now)
    noteCliProbe('claude-cli', 'live', status('a@x.test'), now + HOUR)
    expect(isCoolingDown('claude-cli', now + HOUR)).toBe(true)
  })

  it('unparks when the login identity changes (the owner signed in again as someone else)', () => {
    noteCliProbe('claude-cli', 'live', status('a@x.test'), now)
    recordExhausted('claude-cli', 'usage-cap', { resetAt: now + 20 * HOUR }, now)
    noteCliProbe('claude-cli', 'live', status('b@x.test'), now + HOUR)
    expect(isCoolingDown('claude-cli', now + HOUR)).toBe(false)
  })

  it('a status text with no identity never counts as a change', () => {
    noteCliProbe('codex-cli', 'live', 'Logged in using ChatGPT', now)
    recordExhausted('codex-cli', 'usage-cap', { resetAt: now + 20 * HOUR }, now)
    noteCliProbe('codex-cli', 'live', 'Logged in using ChatGPT', now + HOUR)
    expect(isCoolingDown('codex-cli', now + HOUR)).toBe(true)
  })
})
