import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { cliLimitsSettled, restoreCliLimits, watchCliLimits } from './cli-limit-store'
import { noteCliProbe, parkCliLimit, resetCliProbeMemory } from './cli-limit-park'
import {
  isCoolingDown,
  recordAuthFailure,
  recordExhausted,
  recordRateLimited,
  resetAllProviderHealth,
  resetProviderHealth,
  unhealthyProviders
} from './provider-health'

const HOUR = 60 * 60 * 1000
const now = Date.now()
let file: string

beforeEach(() => {
  resetAllProviderHealth()
  resetCliProbeMemory()
  file = join(mkdtempSync(join(tmpdir(), 'cli-limits-')), 'cli-limits.json')
})

describe('a capped CLI login survives a restart', () => {
  it('writes the limit with its reset when it is parked, and a fresh process restores it', async () => {
    await restoreCliLimits(file, now)
    recordExhausted('codex-cli', 'usage-cap', { resetAt: now + 20 * HOUR, message: 'Usage limit reached.' }, now)
    await cliLimitsSettled()
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([
      { provider: 'codex-cli', until: now + 20 * HOUR, error: 'Usage limit reached.' }
    ])
    resetAllProviderHealth() // the restart: the in-memory record is gone
    await restoreCliLimits(file, now + HOUR)
    const row = unhealthyProviders(now + HOUR).find((u) => u.provider === 'codex-cli')
    expect(row?.reason).toBe('usage-cap')
    expect(row?.until).toBe(now + 20 * HOUR)
  })

  it('keeps the saved limit on a later live check, also when the start check parked the login first', async () => {
    writeFileSync(file, JSON.stringify([{ provider: 'claude-cli', until: now + 20 * HOUR, error: 'Usage limit.' }]))
    const restore = watchCliLimits(file)
    noteCliProbe('claude-cli', 'weekly-limit', 'weekly usage limit reached', now)
    await restore(now)
    noteCliProbe('claude-cli', 'live', '{"loggedIn":true}', now + HOUR)
    expect(isCoolingDown('claude-cli', now + HOUR)).toBe(true)
  })

  it('parking through a probe is stored too', async () => {
    await restoreCliLimits(file, now)
    parkCliLimit('claude-cli', 'weekly-limit', 'weekly usage limit reached', now)
    await cliLimitsSettled()
    expect(JSON.parse(readFileSync(file, 'utf8'))[0].provider).toBe('claude-cli')
  })

  it('Check again (lifting the park) clears the stored limit', async () => {
    await restoreCliLimits(file, now)
    recordExhausted('codex-cli', 'usage-cap', { resetAt: now + 20 * HOUR }, now)
    await cliLimitsSettled()
    resetProviderHealth('codex-cli')
    await cliLimitsSettled()
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([])
    resetAllProviderHealth()
    await restoreCliLimits(file, now)
    expect(isCoolingDown('codex-cli', now)).toBe(false)
  })

  it('ignores a limit whose reset has passed, a damaged file, and anything that is not a CLI login', async () => {
    writeFileSync(
      file,
      JSON.stringify([
        { provider: 'codex-cli', until: now - HOUR, error: 'old' },
        { provider: 'openai', until: now + HOUR, error: 'api key verdicts stay in memory' }
      ])
    )
    await restoreCliLimits(file, now)
    expect(unhealthyProviders(now)).toEqual([])
    writeFileSync(file, '{not json')
    await expect(restoreCliLimits(file, now)).resolves.toBeUndefined()
    expect(unhealthyProviders(now)).toEqual([])
  })

  it('API-key providers are never written', async () => {
    await restoreCliLimits(file, now)
    recordExhausted('openai', 'usage-cap', { resetAt: now + HOUR }, now)
    await cliLimitsSettled()
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([])
  })
})

describe('the window learns of a limit at once', () => {
  it('tells the app when a key is rate limited or rejected, not only for a spent usage window', async () => {
    let told = 0
    await restoreCliLimits(file, now, () => {
      told += 1
    })
    recordRateLimited('custom', undefined, now)
    expect(told).toBe(1)
    recordAuthFailure('openai', '401', now)
    expect(told).toBe(1) // one rejection is not yet a verdict
    recordAuthFailure('openai', '401', now)
    expect(told).toBe(2)
    await cliLimitsSettled()
  })

  it('tells of a limit hit before the saved ones are read, and keeps both', async () => {
    writeFileSync(file, JSON.stringify([{ provider: 'codex-cli', until: now + HOUR, error: 'saved' }]))
    let told = 0
    const restore = watchCliLimits(file, () => {
      told += 1
    })
    recordExhausted('claude-cli', 'usage-cap', { resetAt: now + 2 * HOUR }, now)
    expect(told).toBe(1)
    await cliLimitsSettled()
    expect(readFileSync(file, 'utf8')).toContain('codex-cli') // not written over before it was read

    await restore(now)
    await cliLimitsSettled()
    const kept = JSON.parse(readFileSync(file, 'utf8')) as Array<{ provider: string }>
    expect(kept.map((row) => row.provider).sort()).toEqual(['claude-cli', 'codex-cli'])
  })

  it('keeps the saved reset when the check at the start finds the same login capped', async () => {
    const saved = { provider: 'claude-cli', until: now + 120 * HOUR, error: 'saved' }
    writeFileSync(file, JSON.stringify([saved]))
    const restore = watchCliLimits(file)
    parkCliLimit('claude-cli', 'weekly-limit', 'weekly usage limit reached', now) // no stated reset: an estimate

    await restore(now)
    await cliLimitsSettled()
    expect(unhealthyProviders(now).find((u) => u.provider === 'claude-cli')?.until).toBe(saved.until)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([saved])
  })
})
