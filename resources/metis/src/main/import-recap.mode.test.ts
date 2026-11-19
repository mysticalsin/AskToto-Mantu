import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type Settings } from '@shared/ipc'
import { IMPORT_RECAP_SYSTEM_PREFIX, importRecapSystemPrefixFor, runImportedRecap } from './import-recap'

// The stored-profile guard is covered against a real profile in on-device-fail-closed.test.ts.
vi.mock('./on-device-intent', async () => {
  const { intelligenceRequiresLocal } = await import('@shared/intelligence-pass')
  return { onDeviceOnlyRequested: (s?: Settings) => s !== undefined && intelligenceRequiresLocal(s) }
})

const settings = (): Settings => ({
  ...DEFAULT_SETTINGS,
  provider: 'anthropic',
  providerModels: { ...DEFAULT_SETTINGS.providerModels, anthropic: 'claude-sonnet-4-6' },
  redactSensitive: false
})

async function systemFor(mode: string | undefined): Promise<string> {
  let system = ''
  const createStream = vi.fn(
    (opts: { system: string; handlers: { onDelta: (d: string) => void; onDone: (u: object, c: object) => void } }) => {
      system = opts.system
      opts.handlers.onDelta('## Overview\nok')
      opts.handlers.onDone({}, { status: 'complete', reason: 'stop' })
      return { abort: () => {} }
    }
  )
  await runImportedRecap(
    { jobId: 'j', lines: [{ name: 'A', speaker: 'unknown', text: 'hello', t: 1 }], ...(mode ? { mode } : {}) },
    {
      getSettings: settings,
      getApiKey: () => 'sk-test',
      getAllowedProviders: () => null,
      providerBaseUrl: () => '',
      redactSecrets: (t) => t,
      createStream: createStream as never
    }
  ).catch(() => undefined)
  return system
}

describe('import recap honours the captured mode', () => {
  it('keeps the untrusted-data guard and uses the mode recap layout', () => {
    const prefix = importRecapSystemPrefixFor('sales')
    expect(prefix.startsWith(IMPORT_RECAP_SYSTEM_PREFIX.slice(0, 40))).toBe(true)
    expect(prefix).toContain('UNTRUSTED')
    expect(prefix).toContain('Deal snapshot')
  })
  it('falls back to the generic prefix for no mode or a custom mode', () => {
    expect(importRecapSystemPrefixFor(undefined)).toBe(IMPORT_RECAP_SYSTEM_PREFIX)
    expect(importRecapSystemPrefixFor('my-custom')).toBe(IMPORT_RECAP_SYSTEM_PREFIX)
  })
  it('sends the mode layout to the provider', async () => {
    expect(await systemFor('sales')).toContain('Deal snapshot')
    expect(await systemFor('interview')).not.toContain('Deal snapshot')
  })
})
