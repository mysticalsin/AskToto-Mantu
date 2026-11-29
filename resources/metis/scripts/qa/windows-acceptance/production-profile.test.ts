import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const lifecycleSrc = readFileSync(new URL('./lifecycle.mjs', import.meta.url), 'utf8')
const checksSrc = readFileSync(new URL('./checks.mjs', import.meta.url), 'utf8')
const pkg = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as {
  name?: string
  productName?: string
}
const pkgName = pkg.name

describe('production long-path launch', () => {
  it('launches one acceptance run with ASKTOTO_USERDATA unset', () => {
    expect(lifecycleSrc).toContain('export function buildProductionAppEnv')
    expect(lifecycleSrc).toContain('delete env.ASKTOTO_USERDATA')
    expect(lifecycleSrc).toContain("mode === 'production'")
    expect(lifecycleSrc).not.toMatch(/ASKTOTO_USERDATA\s*=/)
    expect(lifecycleSrc).not.toContain('windowsProductDirName')
    expect(lifecycleSrc).not.toContain('electron-builder.win.yml')
    expect(lifecycleSrc).toContain('package.json')
    expect(lifecycleSrc).toContain('seedOnboardedProfile(profileDir)')
    expect(lifecycleSrc).toContain("path.join(profileDir, 'logs', 'audit.log')")
    const profileLine = lifecycleSrc
      .split('\n')
      .find((entry) => entry.includes('const profileDir = mode === \'production\''))
    expect(profileLine).toContain('productionUserDataDir(userData)')
    expect(checksSrc).toContain("experiment(app, deepPath('C:\\\\acc-lp\\\\prod', 280), 'production')")
  })

  it('keeps the QA env-var launch and builds a default profile past 260 characters', async () => {
    const mod = await import('./lifecycle.mjs')
    const qa = mod.buildAppEnv({ PATH: 'p', OPENAI_API_KEY: 'k' }, 'C:\\ud')
    expect(qa.ASKTOTO_USERDATA).toBe('C:\\ud')
    expect(qa.OPENAI_API_KEY).toBeUndefined()
    expect(typeof mod.buildProductionAppEnv).toBe('function')
    const appData = mod.deepPath('C:\\acc-lp\\prod', 280)
    const env = mod.buildProductionAppEnv(
      { PATH: 'p', ASKTOTO_USERDATA: 'C:\\qa', OPENAI_API_KEY: 'k', ACC_PW: 'pw', GH_TOKEN: 't' },
      appData
    )
    expect(env.ASKTOTO_USERDATA).toBeUndefined()
    expect(env.APPDATA).toBe(appData)
    expect(env.ASKTOTO_SMOKE_REOPEN_PROBE).toBe('1')
    expect(env.PATH).toBe('p')
    expect(env.OPENAI_API_KEY).toBeUndefined()
    expect(env.ACC_PW).toBeUndefined()
    expect(env.GH_TOKEN).toBeUndefined()
    expect(JSON.stringify(env)).not.toMatch(/transcript|confidential|meeting notes/i)
    const profile = mod.productionUserDataDir(appData)
    expect(pkgName).toBe('asktoto')
    expect(pkg.productName).toBeUndefined()
    expect(profile.length).toBeGreaterThan(260)
    expect(profile.startsWith(`${appData}\\`)).toBe(true)
    expect(profile.endsWith(`\\${pkgName}`)).toBe(true)
    expect(profile.endsWith('\\asktoto')).toBe(true)
    expect(profile.endsWith('\\Métis')).toBe(false)
    expect(profile.endsWith('\\Metis')).toBe(false)
    const slashed = `${appData.replace(/\\/g, '/')}/`
    const fromSlashes = mod.productionUserDataDir(slashed)
    expect(fromSlashes.endsWith('\\asktoto')).toBe(true)
    expect(fromSlashes.includes('/')).toBe(false)
    expect(fromSlashes.endsWith('\\Métis')).toBe(false)
    expect(() => mod.assertProductionProfile('C:\\short', 'production')).toThrow(/260/)
    expect(() => mod.assertProductionProfile(appData, 'production')).not.toThrow()
    expect(() => mod.assertProductionProfile('C:\\short', 'isolated')).not.toThrow()
  })

  it('grades the production launch without treating a blocked runner as a product failure', async () => {
    const mod = await import('./probes.mjs')
    const pass = mod.productionProfilePart({ pathLength: 300, askTotoUserData: false, result: 'pass', failures: [] })
    expect(pass).toMatchObject({ id: 'long-paths-production-profile', status: 'PASS' })
    const blocked = mod.productionProfilePart({
      pathLength: 300,
      askTotoUserData: false,
      result: 'blocked',
      failures: []
    })
    expect(blocked.status).toBe('BLOCKED')
    const failed = mod.productionProfilePart({
      pathLength: 300,
      askTotoUserData: false,
      result: 'fail',
      failures: ['renderer_not_ready']
    })
    expect(failed.status).toBe('FAIL')
    expect(failed.summary).toContain('renderer_not_ready')
    expect(
      mod.productionProfilePart({ pathLength: 200, askTotoUserData: false, result: 'pass', failures: [] }).status
    ).toBe('FAIL')
    expect(
      mod.productionProfilePart({ pathLength: 300, askTotoUserData: true, result: 'pass', failures: [] }).status
    ).toBe('FAIL')
    expect(JSON.stringify(pass)).not.toMatch(/[A-Za-z]:\\/)
  })
})
