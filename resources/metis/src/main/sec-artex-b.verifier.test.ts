import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { readCustomMcpPolicy } from './features/custom-mcp/policy'
import { createStdioLauncher } from './features/custom-mcp/stdio-launch'
import { createStore } from '../../license-server/lib/store.mjs'

/**
 * Verifier-owned checks for this security slice.
 * A timeout is an infrastructure error after one retry (INFRASTRUCTURE_TIMEOUT_RETRIES).
 * This suite does not mark cases skipped or expected-fail.
 */
export const INFRASTRUCTURE_TIMEOUT_RETRIES = 1

export function classifyTestFailure(
  error: Error,
  attempt: number
): 'retry' | 'infrastructure-timeout' | 'assertion' {
  const timedOut = /timed out/i.test(error.message)
  if (timedOut && attempt < INFRASTRUCTURE_TIMEOUT_RETRIES) return 'retry'
  if (timedOut) return 'infrastructure-timeout'
  return 'assertion'
}

const VERIFIER_FILES = [
  'cli-installer.pin.security.test.ts',
  'managed-cli-pin.release-blocker.test.ts',
  'features/custom-mcp/stdio-argv-pin.security.test.ts',
  'asr-model-cors.security.test.ts',
  'llm/fm-loopback.security.test.ts',
  'mcp/provider-error-log.security.test.ts',
  'license-restore-allowlist.security.test.ts',
  'sec-artex-b.verifier.test.ts'
]

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  shell: { openPath: vi.fn() }
}))

const HASH = 'b'.repeat(64)
const BIN = '/opt/srv/curl'

function stdioPolicy(args: string[] | null) {
  return readCustomMcpPolicy(
    JSON.stringify({
      customMcp: {
        allowStdio: true,
        stdioExecutables: [{ path: BIN, sha256: HASH }],
        servers: args === null ? null : [{ command: { path: BIN, sha256: HASH, args } }]
      }
    }),
    null,
    false,
    'linux'
  )
}

describe('sec-artex-b verifier', { retry: INFRASTRUCTURE_TIMEOUT_RETRIES, timeout: 15_000 }, () => {
  it('treats a timeout as an infrastructure error only after one retry', () => {
    expect(classifyTestFailure(new Error('Test timed out in 5000ms'), 0)).toBe('retry')
    expect(classifyTestFailure(new Error('hook timed out'), 1)).toBe('infrastructure-timeout')
    expect(classifyTestFailure(new Error('expected true to be false'), 1)).toBe('assertion')
  })

  it('rejects skip and expected-fail markers in this slice', () => {
    const marker = new RegExp(
      '\\b(?:it|test|describe)\\.(?:' + 'skip|todo|fails' + ')\\b|\\b' + 'x' + 'fail\\b',
      'i'
    )
    for (const file of VERIFIER_FILES) {
      const text = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8')
      expect(text, file).not.toMatch(marker)
    }
  })

  it('pins every argv for a non-interpreter, including the empty vector', async () => {
    const launcher = createStdioLauncher({
      platform: 'linux',
      realpath: (p) => p,
      hashFile: async () => HASH,
      baseEnv: { HOME: '/home/synthetic' }
    })
    const vectors = [[], ['--help'], ['--help', '--verbose'], ['a'], ['a', 'a']]
    for (const args of vectors) {
      const open = await launcher.verify({ kind: 'stdio', executable: BIN, args, env: {} }, stdioPolicy(null))
      expect(open).toMatchObject({ ok: false, reason: 'not_pinned' })
      const exact = await launcher.verify({ kind: 'stdio', executable: BIN, args, env: {} }, stdioPolicy(args))
      expect(exact.ok).toBe(true)
      const extra = await launcher.verify(
        { kind: 'stdio', executable: BIN, args: [...args, '--extra'], env: {} },
        stdioPolicy(args)
      )
      expect(extra).toMatchObject({ ok: false, reason: 'not_pinned' })
    }
  })

  it('allowlists model-protocol origins at the documented boundary', async () => {
    const protocol = await import('./asr-model-protocol')
    expect(typeof protocol.asrAllowOrigin).toBe('function')
    const accepted: Array<[string | null, string]> = [
      [null, 'file://'],
      ['', 'file://'],
      ['null', 'null'],
      ['file://', 'file://'],
      ['http://localhost', 'http://localhost'],
      ['http://localhost:5173', 'http://localhost:5173'],
      ['http://127.0.0.1', 'http://127.0.0.1'],
      ['http://127.0.0.1:1', 'http://127.0.0.1:1'],
      ['http://127.0.0.1:65535', 'http://127.0.0.1:65535']
    ]
    for (const [origin, allow] of accepted) expect(protocol.asrAllowOrigin(origin)).toBe(allow)
    for (const origin of [
      'https://evil.example',
      'http://evil.example',
      'http://localhost.evil.example',
      'http://user:pw@127.0.0.1:1',
      'https://127.0.0.1:5173',
      'http://127.0.0.1:65536'
    ]) {
      expect(protocol.asrAllowOrigin(origin)).toBeNull()
    }
  })

  it('refuses a packument that drifts from the pin or leaves the registry', async () => {
    const pinMod = await import('./managed-cli-pin')
    const pin = { version: '1.2.3', integrity: `sha512-${'A'.repeat(86)}==` }
    const tarball = 'https://registry.npmjs.org/@scope/pkg/-/pkg-1.2.3.tgz'
    expect(pinMod.decidePackument(pin, { version: pin.version, dist: { tarball, integrity: pin.integrity } }).ok).toBe(
      true
    )
    for (const version of ['1.2.4', '0.0.1-not-pinned', '1.2.3 ', '', 'TODO']) {
      expect(
        pinMod.decidePackument(pin, { version, dist: { tarball, integrity: pin.integrity } }).ok
      ).toBe(false)
    }
    for (const bad of [
      'https://example.invalid/pkg.tgz',
      'http://registry.npmjs.org/@scope/pkg/-/pkg-1.2.3.tgz',
      'https://registry.npmjs.org.evil.example/pkg.tgz',
      'https://user:pass@registry.npmjs.org/@scope/pkg/-/pkg.tgz'
    ]) {
      expect(
        pinMod.decidePackument(pin, { version: pin.version, dist: { tarball: bad, integrity: pin.integrity } }).ok
      ).toBe(false)
    }
    expect(pinMod.decidePackument({ version: 'TODO', integrity: 'TODO' }, { version: 'TODO', dist: { tarball, integrity: 'TODO' } }).ok).toBe(
      false
    )
  })

  it('authorizes the fm gate only for the launch token and the loopback Host', async () => {
    const gate = await import('./llm/fm-loopback-gate')
    const token = 'synthetic-fm-token-0123456789abcdef'
    const port = 9
    const expected = { token, port }
    expect(gate.authorizeFmRequest({ authorization: null, host: `127.0.0.1:${port}` }, expected)).toBe(401)
    expect(gate.authorizeFmRequest({ authorization: '', host: `127.0.0.1:${port}` }, expected)).toBe(401)
    expect(gate.authorizeFmRequest({ authorization: 'Bearer ', host: `localhost:${port}` }, expected)).toBe(401)
    expect(gate.authorizeFmRequest({ authorization: `Bearer ${token}x`, host: `127.0.0.1:${port}` }, expected)).toBe(401)
    expect(gate.authorizeFmRequest({ authorization: `Bearer ${token}`, host: 'evil.example' }, expected)).toBe(403)
    expect(gate.authorizeFmRequest({ authorization: `Bearer ${token}`, host: `127.0.0.1:${port + 1}` }, expected)).toBe(403)
    expect(gate.authorizeFmRequest({ authorization: `Bearer ${token}`, host: null }, expected)).toBe(403)
    expect(gate.authorizeFmRequest({ authorization: `Bearer ${token}`, host: `127.0.0.1:${port}` }, expected)).toBe(200)
    expect(gate.authorizeFmRequest({ authorization: `Bearer ${token}`, host: `localhost:${port}` }, expected)).toBe(200)
  })

  it('redacts bearer, sk- tokens and url userinfo before a provider error is logged', async () => {
    const log = await import('./mcp/provider-error-log')
    const samples = [
      'connect failed Authorization: Bearer sk-live-abcdef',
      'fetch failed https://user:secret@example.invalid/mcp status 500',
      'HTTP 401 Bearer sk-live-abcdef'
    ]
    for (const message of samples) {
      const line = log.loggedProviderError(new Error(message))
      expect(line).not.toContain('sk-live')
      expect(line).not.toContain('user:secret')
      expect(line).toMatch(/^Error http=/)
    }
    expect(log.loggedProviderError(new Error(samples[0]))).toContain('[redacted]')
    expect(log.loggedProviderError(new Error('HTTP 401 unreachable'))).toContain('http=401')
    expect(log.loggedProviderError(new Error('socket hang up'))).toContain('http=none')
  })

  it('keeps known license fields and drops every other own property', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'metis-license-verifier-'))
    try {
      const store = createStore(join(dir, 'licenses.json'))
      await store.load()
      const extras = ['role', 'isAdmin', 'owner']
      for (const extra of extras) {
        store.replaceAll([
          {
            licenseKey: `k-${extra}`,
            seatCap: 2,
            activations: [],
            companyName: 'Synthetic',
            [extra]: 'admin'
          }
        ])
        const found = store.findByKey(`k-${extra}`)
        expect(found[extra]).toBeUndefined()
        expect(found.licenseKey).toBe(`k-${extra}`)
        expect(found.seatCap).toBe(2)
        expect(found.companyName).toBe('Synthetic')
      }
      await store.idle()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
