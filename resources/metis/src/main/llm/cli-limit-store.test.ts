import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { restoreCliLimits } from './cli-limit-store'
import { parkCliLimit } from './cli-limit-park'
import { isCoolingDown, recordExhausted, resetAllProviderHealth, resetProviderHealth, unhealthyProviders } from './provider-health'

const HOUR = 60 * 60 * 1000
const now = Date.now()
let file: string

beforeEach(() => {
  resetAllProviderHealth()
  file = join(mkdtempSync(join(tmpdir(), 'cli-limits-')), 'cli-limits.json')
})

describe('a capped CLI login survives a restart', () => {
  it('writes the limit with its reset when it is parked, and a fresh process restores it', () => {
    restoreCliLimits(file, now)
    recordExhausted('codex-cli', 'usage-cap', { resetAt: now + 20 * HOUR, message: 'Usage limit reached.' }, now)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([
      { provider: 'codex-cli', until: now + 20 * HOUR, error: 'Usage limit reached.' }
    ])
    resetAllProviderHealth() // the restart: the in-memory record is gone
    restoreCliLimits(file, now + HOUR)
    const row = unhealthyProviders(now + HOUR).find((u) => u.provider === 'codex-cli')
    expect(row?.reason).toBe('usage-cap')
    expect(row?.until).toBe(now + 20 * HOUR)
  })

  it('parking through a probe is stored too', () => {
    restoreCliLimits(file, now)
    parkCliLimit('claude-cli', 'weekly-limit', 'weekly usage limit reached', now)
    expect(JSON.parse(readFileSync(file, 'utf8'))[0].provider).toBe('claude-cli')
  })

  it('Check again (lifting the park) clears the stored limit', () => {
    restoreCliLimits(file, now)
    recordExhausted('codex-cli', 'usage-cap', { resetAt: now + 20 * HOUR }, now)
    resetProviderHealth('codex-cli')
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([])
    resetAllProviderHealth()
    restoreCliLimits(file, now)
    expect(isCoolingDown('codex-cli', now)).toBe(false)
  })

  it('ignores a limit whose reset has passed, a damaged file, and anything that is not a CLI login', () => {
    writeFileSync(
      file,
      JSON.stringify([
        { provider: 'codex-cli', until: now - HOUR, error: 'old' },
        { provider: 'openai', until: now + HOUR, error: 'api key verdicts stay in memory' }
      ])
    )
    restoreCliLimits(file, now)
    expect(unhealthyProviders(now)).toEqual([])
    writeFileSync(file, '{not json')
    expect(() => restoreCliLimits(file, now)).not.toThrow()
    expect(unhealthyProviders(now)).toEqual([])
  })

  it('API-key providers are never written', () => {
    restoreCliLimits(file, now)
    recordExhausted('openai', 'usage-cap', { resetAt: now + HOUR }, now)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([])
  })
})
