import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../src/test-helpers/module-source'

const here = dirname(fileURLToPath(import.meta.url))

describe('hardening pin', () => {
  it('pins the Windows charge probe to the System32 powershell path', () => {
    const text = readModuleSource(here, '../../src/main/careful-pass-power').text
    expect(text).toContain(
      "exec(WINDOWS_POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', WIN_CHARGE_QUERY], env)"
    )
  })
})
