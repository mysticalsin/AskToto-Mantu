import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const LOGGERS = ['mcpClient.ts', 'clickupOAuth.ts', 'planeOAuth.ts']

describe('METIS-09 provider error redaction', () => {
  it('logs a redacted class and status, not the raw bearer', async () => {
    for (const file of LOGGERS) {
      const src = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8')
      expect(src, file).not.toMatch(/mainLog\.warn\([^)]*errMsg\(e\)\)/)
    }
    const mod = await import('./provider-error-log')
    const line = mod.loggedProviderError(new Error('connect failed Authorization: Bearer sk-live-abcdef'))
    expect(line).toContain('[redacted]')
    expect(line).not.toContain('sk-live')
    expect(line).toMatch(/Error/)
    expect(line).toMatch(/http=/)
  })
})
