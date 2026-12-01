import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readModuleSource } from '../../src/test-helpers/module-source'
import { audit } from './audit'
import { PRESENCE_MEMO_TEXT, REQUEST_TIMEOUT_MS } from './contract'
import { LOGO_DATA_URI } from './logo'
import { isAllowedOutbound } from './allowlist'
import {
  ACCESS_TOKEN,
  JOIN_URL,
  OID,
  PERSON,
  SECRET,
  THREAD,
  createTestEnv,
  happyJoin,
  recorded,
  resetHarness
} from './testing/support'

const here = dirname(fileURLToPath(import.meta.url))
const SYNTHETIC_PREFIX = '00000000-0000-4000-8000-0000000000'

function guidProblems(name: string, text: string): string[] {
  const problems: string[] = []
  const pattern = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{0,12}/gi
  const exact = /^00000000-0000-4000-8000-0000000000\d{2}$/i
  for (const match of text.matchAll(pattern)) {
    const token = match[0]
    if (token === SYNTHETIC_PREFIX || exact.test(token)) continue
    problems.push(`${name}: ${token}`)
  }
  return problems
}

function collectSources(dir: string, prefix: string): { name: string; text: string }[] {
  const found: { name: string; text: string }[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      found.push(...collectSources(join(dir, entry.name), `${prefix}${entry.name}/`))
      continue
    }
    if (!entry.name.endsWith('.ts')) continue
    const spec = `${prefix}${entry.name.replace(/\.ts$/, '')}`
    found.push({ name: spec, text: readModuleSource(here, spec).text })
  }
  return found
}

function unexpectedFetchCall(line: string): boolean {
  if (!/\bfetch\s*\(/.test(line)) return false
  return !/^\s*(export\s+)?(async\s+)?fetch\s*\(/.test(line)
}

function productionSources(): { name: string; text: string }[] {
  return readdirSync(here)
    .filter(name => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .map(name => ({ name, text: readModuleSource(here, `./${name}`).text }))
}

describe('package policy', () => {
  beforeEach(async () => {
    await resetHarness()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('uses the exact memo sentence', () => {
    expect(PRESENCE_MEMO_TEXT).toBe('Métis is recording this call.')
  })

  it('does not name a media or recording API', () => {
    const forbidden = ['updateRecordingStatus', 'playPrompt', 'subscribeToTone', 'appHostedMediaConfig']
    for (const source of productionSources()) {
      for (const name of forbidden) expect(source.text, source.name).not.toContain(name)
      expect(source.text, source.name).not.toMatch(/\brecord\b/)
    }
  })

  it('logs only through the audit helper and fetches only through the allowlist', () => {
    for (const source of productionSources()) {
      if (source.name !== 'audit.ts') {
        expect(source.text, source.name).not.toMatch(/console\.(log|info|warn|error|debug)\s*\(/)
      }
      if (source.name !== 'allowlist.ts') {
        const calls = source.text.split('\n').filter(line => unexpectedFetchCall(line))
        expect(calls, source.name).toEqual([])
      }
    }
    const auditSource = productionSources().find(source => source.name === 'audit.ts')
    expect(auditSource?.text).not.toMatch(/\bconsole\.log\s*\(/)
    expect(auditSource?.text).toContain('console.info({ evt, state, code, mk })')
  })

  it('writes one structured audit object and does not call console.log', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    audit('join', 'joining', 202, '0123456789ab')
    expect(log).not.toHaveBeenCalled()
    expect(info).toHaveBeenCalledTimes(1)
    expect(info.mock.calls[0]).toEqual([{ evt: 'join', state: 'joining', code: 202, mk: '0123456789ab' }])
  })

  it('keeps fixture ids and the client secret visibly synthetic', () => {
    const bad = collectSources(here, './').flatMap(source => guidProblems(source.name, source.text))
    const readme = readFileSync(join(here, '../README.md'), 'utf8')
    const wrangler = readFileSync(join(here, '../wrangler.jsonc'), 'utf8')
    bad.push(...guidProblems('package', `${readme}\n${wrangler}`))
    expect(bad).toEqual([])
    expect(SECRET).toMatch(/^synthetic-test-secret-\d{2}$/)
    const support = readModuleSource(here, './testing/support').text
    expect(support).not.toMatch(/fixture-client-secret|fixture-access-token|fixture-kid/)
  })

  it('bounds every outbound request at 15 seconds', () => {
    const allowlist = productionSources().find(source => source.name === 'allowlist.ts')
    expect(allowlist?.text).toContain('AbortSignal.timeout(REQUEST_TIMEOUT_MS)')
    expect(REQUEST_TIMEOUT_MS).toBe(15_000)
  })

  it('allows only the Microsoft hosts the service is permitted to reach', () => {
    expect(isAllowedOutbound('https://login.microsoftonline.com/common/oauth2/v2.0/token')).toBe(true)
    expect(isAllowedOutbound('https://graph.microsoft.com/v1.0/chats/x')).toBe(true)
    expect(isAllowedOutbound('https://login.botframework.com/v1/.well-known/keys')).toBe(true)
    expect(isAllowedOutbound('https://api.aps.skype.com/v1/keys')).toBe(true)
    expect(isAllowedOutbound('https://smba.trafficmanager.net/teams/v3/conversations/x/activities')).toBe(true)
    expect(isAllowedOutbound('https://evil.example/token')).toBe(false)
    expect(isAllowedOutbound('http://graph.microsoft.com/v1.0/chats/x')).toBe(false)
    expect(isAllowedOutbound('https://graph.microsoft.com.evil.example/v1.0')).toBe(false)
    expect(isAllowedOutbound('https://user:pass@graph.microsoft.com/v1.0')).toBe(false)
    expect(isAllowedOutbound('https://graph.microsoft.com:8443/v1.0/chats/x')).toBe(false)
    expect(isAllowedOutbound('https://login.microsoftonline.com:444/common/oauth2/v2.0/token')).toBe(false)
    const trusted = 'https://smba.trafficmanager.net/amer/v3/conversations/x/activities'
    expect(isAllowedOutbound(trusted, [trusted])).toBe(true)
    expect(isAllowedOutbound('https://evil.example/hook', ['https://evil.example/hook'])).toBe(false)
  })

  it('proves a joined call only fetches allowlisted URLs', async () => {
    const env = createTestEnv()
    const joined = await happyJoin(env)
    expect(joined.response.status).toBe(202)
    for (const call of recorded()) {
      expect(isAllowedOutbound(call.url), call.url).toBe(true)
    }
  })

  it('keeps thread ids, URLs, tokens, names, and the memo out of log lines', async () => {
    const env = createTestEnv()
    const logs: string[] = []
    const stray: unknown[][] = []
    vi.spyOn(console, 'info').mockImplementation(entry => {
      logs.push(JSON.stringify(entry))
    })
    for (const method of ['log', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => {
        stray.push(args)
      })
    }
    const joined = await happyJoin(env)
    expect(joined.response.status).toBe(202)
    expect(logs.length).toBeGreaterThan(0)
    const blob = logs.join('\n')
    expect(blob).not.toContain(THREAD)
    expect(blob).not.toContain(JOIN_URL)
    expect(blob).not.toContain(SECRET)
    expect(blob).not.toContain(ACCESS_TOKEN)
    expect(blob).not.toContain(PRESENCE_MEMO_TEXT)
    expect(blob).not.toContain(PERSON)
    expect(blob).not.toContain(OID)
    expect(blob).not.toContain(joined.token)
    for (const line of logs) {
      const parsed = JSON.parse(line) as Record<string, unknown>
      expect(Object.keys(parsed).sort()).toEqual(['code', 'evt', 'mk', 'state'])
      expect(parsed.mk).toMatch(/^[0-9a-f]{12}$/)
      expect(typeof parsed.code).toBe('number')
    }
    expect(stray).toEqual([])
  })

  it('ships a 48 px logo whose bytes match the card data URI', () => {
    const png = readFileSync(join(here, '../assets/logo-48.png'))
    expect(png.readUInt32BE(16)).toBe(48)
    expect(png.readUInt32BE(20)).toBe(48)
    expect(LOGO_DATA_URI.startsWith('data:image/png;base64,')).toBe(true)
    const encoded = LOGO_DATA_URI.slice('data:image/png;base64,'.length)
    expect(Buffer.from(encoded, 'base64').equals(png)).toBe(true)
  })
})
