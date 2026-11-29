import fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  shell: { openPath: vi.fn() }
}))

import { normalizeExecPath, WinSpawnError } from './win-spawn'

/** Fixed so a CI failure reprints the same counterexample. Logged once per property. */
const SEED = 20261129

const label = fc
  .array(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789'.split('')), { minLength: 1, maxLength: 8 })
  .map((chars) => chars.join(''))

const uncPath = fc.tuple(label, label, label).map(([host, share, file]) => `\\\\${host}\\${share}\\${file}.exe`)
const uncForward = fc.tuple(label, label, label).map(([host, share, file]) => `//${host}/${share}/${file}.exe`)
const devicePath = fc
  .tuple(fc.constantFrom('\\\\?\\', '\\\\.\\', '//?/', '//./'), fc.string({ maxLength: 24 }))
  .map(([prefix, rest]) => prefix + rest)

function refused(input: string): WinSpawnError {
  try {
    normalizeExecPath(input, { platform: 'win32', allowUnc: false })
  } catch (error) {
    if (error instanceof WinSpawnError) return error
    throw error
  }
  throw new Error(`normalizeExecPath accepted ${JSON.stringify(input)}`)
}

describe('normalizeExecPath properties (P3)', () => {
  it('rejects every UNC and device path before any filesystem call', () => {
    console.log(`fast-check normalizeExecPath seed=${SEED} numRuns=1000`)
    // node:fs namespace exports are not configurable under ESM, so vi.spyOn throws before the
    // property runs. The refusal path is string checks only; the function body must not call fs.
    const body = normalizeExecPath.toString()
    for (const name of ['realpathSync', 'statSync', 'accessSync', 'openSync', 'readFileSync']) {
      expect(body).not.toContain(name)
    }
    fc.assert(
      fc.property(fc.oneof(uncPath, uncForward), devicePath, (unc, device) => {
        if (refused(unc).reason !== 'unc') return false
        return refused(device).reason === 'device'
      }),
      { numRuns: 1000, seed: SEED }
    )
  })
})
