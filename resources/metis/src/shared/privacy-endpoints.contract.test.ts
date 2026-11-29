import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, METIS_WORKER_URL, SettingsSchema } from './ipc'
import {
  DEFAULT_OPERATOR_URL,
  cloudflareConnectHref,
  operatorUrlConfigured,
  resolveOperatorBaseUrl,
  resolveOperatorCredential
} from './operator'

const ROOT = join(__dirname, '..', '..')
const TEXT = new Set(['ts', 'tsx', 'js', 'mjs', 'cjs', 'md', 'json', 'yml', 'yaml', 'html', 'css', 'toml', 'txt', 'sh'])
const SKIP = new Set(['node_modules', '.git', 'dist', 'out', 'coverage', 'release'])

/** workers.dev account labels in `text` that are not the documentation placeholder `example`. */
function foreignWorkersAccounts(text: string): boolean {
  for (const match of text.matchAll(/([a-z0-9-]+)\.workers\.dev/gi)) {
    if (match[1].toLowerCase() !== 'example') return true
  }
  return false
}

/** Relative paths under the repo whose text names a non-example workers.dev account. */
function foreignWorkersFiles(): string[] {
  const hits: string[] = []
  const walk = (dir: string): void => {
    let names: string[]
    try {
      names = readdirSync(dir, { encoding: 'utf8' })
    } catch {
      return
    }
    for (const name of names) {
      if (SKIP.has(name)) continue
      const full = join(dir, name)
      let info: ReturnType<typeof lstatSync>
      try {
        info = lstatSync(full)
      } catch {
        continue
      }
      if (info.isSymbolicLink()) continue
      if (info.isDirectory()) {
        walk(full)
        continue
      }
      if (!info.isFile()) continue
      const dot = name.lastIndexOf('.')
      const ext = dot >= 0 ? name.slice(dot + 1).toLowerCase() : ''
      if (!TEXT.has(ext) || info.size > 2_000_000) continue
      try {
        if (foreignWorkersAccounts(readFileSync(full, 'utf8'))) hits.push(full.slice(ROOT.length + 1))
      } catch {
        // Unreadable files are reported by the scan outside this contract, not guessed here.
      }
    }
  }
  walk(ROOT)
  return hits.sort()
}

describe('public endpoints ship no personal account', () => {
  it('keeps the compiled Worker and Operator hosts empty', () => {
    expect(METIS_WORKER_URL).toBe('')
    expect(DEFAULT_OPERATOR_URL).toBe('')
    expect(METIS_WORKER_URL).not.toMatch(/workers\.dev/i)
    expect(DEFAULT_OPERATOR_URL).not.toMatch(/workers\.dev/i)
    expect(DEFAULT_SETTINGS.cloudflareBaseUrl).toBe('')
    expect(SettingsSchema.parse(DEFAULT_SETTINGS).cloudflareBaseUrl).toBe('')
    expect(SettingsSchema.parse(DEFAULT_SETTINGS).operatorUrl).toBe('')
  })

  it('names no non-example workers.dev account anywhere in the tree', () => {
    expect(foreignWorkersFiles()).toEqual([])
  })

  it('accepts an https endpoint from settings or managed config and refuses http', () => {
    expect(METIS_WORKER_URL).toBe('')
    const managed = SettingsSchema.parse({
      ...DEFAULT_SETTINGS,
      cloudflareBaseUrl: 'https://proxy.example.test/v1',
      operatorUrl: 'https://operator.example.test'
    })
    expect(managed.cloudflareBaseUrl).toBe('https://proxy.example.test/v1')
    expect(managed.operatorUrl).toBe('https://operator.example.test')
    expect(SettingsSchema.safeParse({ ...DEFAULT_SETTINGS, cloudflareBaseUrl: '' }).success).toBe(true)
    expect(SettingsSchema.safeParse({ ...DEFAULT_SETTINGS, operatorUrl: '' }).success).toBe(true)
    expect(
      SettingsSchema.safeParse({ ...DEFAULT_SETTINGS, cloudflareBaseUrl: 'http://proxy.example.test/v1' }).success
    ).toBe(false)
    expect(SettingsSchema.safeParse({ ...DEFAULT_SETTINGS, operatorUrl: 'http://operator.example.test' }).success).toBe(
      false
    )
    expect(SettingsSchema.safeParse({ ...DEFAULT_SETTINGS, cloudflareBaseUrl: 'not a url' }).success).toBe(false)
    expect(SettingsSchema.safeParse({ ...DEFAULT_SETTINGS, operatorUrl: 'javascript:alert(1)' }).success).toBe(false)
  })
})

describe('Operator routing uses configuration only', () => {
  it('resolves nothing when the address is missing, blank, or not https', () => {
    expect(resolveOperatorBaseUrl({}, {})).toBe('')
    expect(resolveOperatorBaseUrl(null, {})).toBe('')
    expect(resolveOperatorBaseUrl(undefined, {})).toBe('')
    expect(resolveOperatorBaseUrl({ operatorUrl: '' }, {})).toBe('')
    expect(resolveOperatorBaseUrl({ operatorUrl: '   ' }, {})).toBe('')
    expect(resolveOperatorBaseUrl({}, { METIS_OPERATOR_URL: '   ' })).toBe('')
    expect(resolveOperatorBaseUrl({}, { METIS_OPERATOR_URL: '' })).toBe('')
    expect(resolveOperatorBaseUrl({ operatorUrl: 'http://localhost:8787' }, {})).toBe('')
    expect(resolveOperatorBaseUrl({ operatorUrl: 'not a url' }, {})).toBe('')
    expect(resolveOperatorBaseUrl({ operatorUrl: 'javascript:alert(1)' }, {})).toBe('')
    expect(operatorUrlConfigured({})).toBe(false)
    expect(operatorUrlConfigured(null)).toBe(false)
    expect(operatorUrlConfigured({ operatorUrl: '   ' })).toBe(false)
    expect(cloudflareConnectHref({}, {})).toBeNull()
    expect(cloudflareConnectHref(null, {})).toBeNull()
    expect(cloudflareConnectHref({ operatorUrl: 'http://localhost:8787' }, {})).toBeNull()
  })

  it('routes to the configured https address from settings, then env', () => {
    expect(DEFAULT_OPERATOR_URL).toBe('')
    expect(resolveOperatorBaseUrl({ operatorUrl: 'https://operator.example.test/' }, {})).toBe(
      'https://operator.example.test'
    )
    expect(resolveOperatorBaseUrl({}, { METIS_OPERATOR_URL: '  https://env.example.test/  ' })).toBe(
      'https://env.example.test'
    )
    expect(
      resolveOperatorBaseUrl(
        { operatorUrl: 'https://from-settings.example.test' },
        { METIS_OPERATOR_URL: 'https://from-env.example.test' }
      )
    ).toBe('https://from-settings.example.test')
    expect(cloudflareConnectHref({ operatorUrl: 'https://operator.example.test/' }, {})).toBe(
      'https://operator.example.test/cloudflare/connect'
    )
    expect(operatorUrlConfigured({ operatorUrl: 'https://operator.example.test' })).toBe(true)
    expect(operatorUrlConfigured({}, { METIS_OPERATOR_URL: 'https://env.example.test' })).toBe(true)
    expect(resolveOperatorBaseUrl({ operatorUrl: 'HTTPS://Operator.Example.Test/path/' }, {})).toBe(
      'HTTPS://Operator.Example.Test/path'
    )
  })

  it('does not attach an environment ingest secret when no Operator URL resolves', () => {
    const env = { METIS_OPERATOR_INGEST_SECRET: 'synthetic-environment-credential' }
    expect(resolveOperatorCredential({}, env)).toBe('')
    expect(resolveOperatorCredential({ operatorUrl: '   ' }, env)).toBe('')
    expect(resolveOperatorCredential({}, { ...env, METIS_OPERATOR_URL: 'https://operator.example.test' })).toBe(
      env.METIS_OPERATOR_INGEST_SECRET
    )
    expect(
      resolveOperatorCredential({ operatorUrl: 'https://other.example.test' }, {
        ...env,
        METIS_OPERATOR_URL: 'https://operator.example.test'
      })
    ).toBe('')
  })

  it('returns the same answer for the same input every time', () => {
    expect(DEFAULT_OPERATOR_URL).toBe('')
    const env = { METIS_OPERATOR_URL: 'https://env.example.test/' }
    const once = resolveOperatorBaseUrl({}, env)
    expect(once).toBe('https://env.example.test')
    expect(resolveOperatorBaseUrl({}, env)).toBe(once)
    expect(resolveOperatorBaseUrl({}, {})).toBe(resolveOperatorBaseUrl({}, {}))
  })
})
