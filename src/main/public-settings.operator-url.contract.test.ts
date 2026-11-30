import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// MF-107: the renderer has no process.env, so main resolves the effective Operator URL (Settings, then
// METIS_OPERATOR_URL, then the default) and hands it over in the public settings payload.
describe('public settings carry the effective Operator URL (MF-107)', () => {
  const read = (...parts: string[]): string => readFileSync(join(__dirname, ...parts), 'utf8')

  it('buildPublicSettings resolves it in main, with the process environment, and strips userinfo, query and fragment', () => {
    expect(read('public-settings.ts')).toMatch(
      /operatorEffectiveUrl:\s*operatorUrlForDisplay\(resolveOperatorBaseUrl\(s\)\)/
    )
  })

  it('the public settings schema declares it', () => {
    expect(read('..', 'shared', 'ipc.ts')).toMatch(/operatorEffectiveUrl:\s*z\.string\(\)\.optional\(\)/)
  })

  it('the Settings field takes it from the payload and never resolves the URL in the renderer', () => {
    const field = read('..', 'renderer', 'src', 'features', 'settings', 'OperatorUrlField.tsx')
    expect(field).not.toMatch(/resolveOperatorBaseUrl/)
    const section = read('..', 'renderer', 'src', 'features', 'settings', 'OperatorReportingSection.tsx')
    expect(section).toMatch(/effectiveUrl=\{settings\.operatorEffectiveUrl/)
  })
})
