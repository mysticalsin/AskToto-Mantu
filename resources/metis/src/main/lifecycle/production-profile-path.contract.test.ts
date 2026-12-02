import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LONG_PROFILE_THRESHOLD } from './profile-path'

const ext = ['t', 's'].join('')
const read = (...parts: string[]) => readFileSync(join(...parts), 'utf8').replace(/\r\n/g, '\n')
const indexSrc = read(__dirname, '..', `index.${ext}`)
const profileSrc = read(__dirname, `profile-path.${ext}`)
const pathsSrc = read(__dirname, '..', 'infra', 'storage', `paths.${ext}`)
const loggerSrc = read(__dirname, '..', `logger.${ext}`)
const logPathSrc = read(__dirname, '..', `log-path.${ext}`)
const teamSrc = read(__dirname, '..', 'infra', 'storage', `team-folder-check.${ext}`)
const historySrc = read(__dirname, '..', 'ipc', `history-ipc.${ext}`)
const composeSrc = read(__dirname, '..', 'features', 'artifacts', `compose.${ext}`)
const gateSrc = read(__dirname, `startup-gate.${ext}`)

describe('production profile prefix (W1)', () => {
  it('does not prefix userData only inside the ASKTOTO_USERDATA branch', () => {
    expect(indexSrc).not.toMatch(/if\s*\(\s*process\.env\.ASKTOTO_USERDATA\s*\)\s*\{[^}]*chromiumProfilePath/)
    expect(indexSrc).not.toMatch(/if\s*\(\s*process\.env\.ASKTOTO_USERDATA\s*\)[^{;\n]*chromiumProfilePath/)
    expect(indexSrc).not.toContain('chromiumProfilePath')
    expect(indexSrc).not.toMatch(/process\.env\.ASKTOTO_USERDATA\s*=/)
  })

  it('applies the resolved profile, env or default, before claimStartup and after the dev suffix', () => {
    const line = indexSrc.split('\n').find((entry) => entry.includes('applyResolvedChromiumProfile('))
    expect(line?.startsWith('applyResolvedChromiumProfile(app, process.env.ASKTOTO_USERDATA)')).toBe(true)
    const applyAt = indexSrc.indexOf('applyResolvedChromiumProfile(')
    const devAt = indexSrc.indexOf("`${app.getPath('userData')}-dev`")
    const claimAt = indexSrc.indexOf('claimStartup(')
    expect(devAt).toBeGreaterThan(-1)
    expect(applyAt).toBeGreaterThan(devAt)
    expect(applyAt).toBeLessThan(claimAt)
  })

  it('resolves the default userData in the helper and keeps the lock refusal', () => {
    expect(profileSrc).toContain('export function applyResolvedChromiumProfile')
    expect(profileSrc).toContain("app.getPath('userData')")
    expect(profileSrc).toContain('chromiumProfilePath(')
    expect(profileSrc).toContain('prefixed !== resolved')
    expect(gateSrc).toContain('requestSingleInstanceLock()')
    expect(gateSrc).toContain('single_instance_lock_denied')
  })

  it('prefixes meeting, log, and team-folder comparison paths with the same helper', () => {
    expect(pathsSrc).toContain('chromiumProfilePath(')
    expect(pathsSrc).not.toMatch(/return settings\.meetingsFolder\b/)
    expect(pathsSrc).not.toMatch(/return join\(qaUserData/)
    expect(loggerSrc).toContain('chromiumProfilePath(')
    expect(logPathSrc).toContain('chromiumProfilePath(')
    expect(teamSrc).toContain('withoutVerbatimPrefix(')
    expect(historySrc).toContain('withoutVerbatimPrefix(target.path)')
    expect(composeSrc).toContain('shell.openPath(withoutVerbatimPrefix(path))')
    expect(indexSrc).toContain('shell.openPath(withoutVerbatimPrefix(')
    const supportSrc = read(__dirname, `support-wiring.${ext}`)
    expect(supportSrc).toContain('shell.openPath(withoutVerbatimPrefix(path))')
    expect(supportSrc).toContain('shell.showItemInFolder(withoutVerbatimPrefix(path))')
  })

  it('gives Settings the plain meetings path and still prefixes a 160-character Windows folder', async () => {
    expect(indexSrc).toContain('resolvedMeetingsFolder: withoutVerbatimPrefix(resolveMeetingsFolder(')
    expect(pathsSrc).toContain('chromiumProfilePath(folder)')
    const workspaceSrc = read(__dirname, '..', 'ipc', `workspace-ipc.${ext}`)
    expect(workspaceSrc).toContain('pathExists(dir)')
    expect(workspaceSrc).toContain('await openPath(dir)')
    expect(workspaceSrc).toContain('return { ok: false, path: withoutVerbatimPrefix(dir) }')
    expect(workspaceSrc).toContain('return { ok: true, path: withoutVerbatimPrefix(dir) }')
    const { chromiumProfilePath, withoutVerbatimPrefix } = await import('./profile-path')
    const plain = `C:\\${'m'.repeat(LONG_PROFILE_THRESHOLD - 3)}`
    expect(plain).toHaveLength(LONG_PROFILE_THRESHOLD)
    const prefixed = chromiumProfilePath(plain, 'win32')
    expect(prefixed).toBe(`\\\\?\\${plain}`)
    expect(withoutVerbatimPrefix(prefixed)).toBe(plain)
    const unc = `\\\\server\\share\\${'u'.repeat(LONG_PROFILE_THRESHOLD)}`
    expect(withoutVerbatimPrefix(chromiumProfilePath(unc, 'win32'))).toBe(unc)
  })
})

describe('applyResolvedChromiumProfile', () => {
  it('prefixes a long default profile and leaves a short one installed as-is', async () => {
    const { applyResolvedChromiumProfile, chromiumProfilePath } = await import('./profile-path')
    const drive = (length: number) => `C:\\${'a'.repeat(length - 3)}`
    const short = drive(LONG_PROFILE_THRESHOLD - 1)
    const exact = drive(LONG_PROFILE_THRESHOLD)
    const untouched = fakeApp(short)
    expect(applyResolvedChromiumProfile(untouched, undefined, 'win32')).toBe(short)
    expect(untouched.calls).toEqual([])
    const prefixed = fakeApp(exact)
    expect(applyResolvedChromiumProfile(prefixed, undefined, 'win32')).toBe(`\\\\?\\${exact}`)
    expect(prefixed.calls).toEqual([`\\\\?\\${exact}`])
    const explicit = fakeApp('C:\\do-not-read')
    explicit.getPath = () => {
      throw new Error('default path must not be read when the env profile is set')
    }
    expect(applyResolvedChromiumProfile(explicit, exact, 'win32')).toBe(chromiumProfilePath(exact, 'win32'))
    expect(explicit.calls).toEqual([`\\\\?\\${exact}`])
  })

  it('keeps short, relative, device, and already prefixed explicit profiles unchanged', async () => {
    const { applyResolvedChromiumProfile } = await import('./profile-path')
    const cases = [
      `C:\\${'a'.repeat(156)}`,
      'r'.repeat(LONG_PROFILE_THRESHOLD),
      `\\\\.\\${'d'.repeat(LONG_PROFILE_THRESHOLD)}`,
      `\\\\?\\C:\\${'a'.repeat(LONG_PROFILE_THRESHOLD)}`,
      '   '
    ]
    for (const path of cases) {
      const app = fakeApp('C:\\unused')
      app.getPath = () => {
        throw new Error('explicit profile')
      }
      expect(applyResolvedChromiumProfile(app, path, 'win32')).toBe(path)
      expect(app.calls).toEqual([path])
    }
    const unset = fakeApp(`\\\\?\\C:\\${'a'.repeat(LONG_PROFILE_THRESHOLD)}`)
    expect(applyResolvedChromiumProfile(unset, '', 'win32')).toBe(unset.getPath('userData'))
    expect(unset.calls).toEqual([])
  })

  it('normalises a long explicit profile and maps a long UNC default', async () => {
    const { applyResolvedChromiumProfile } = await import('./profile-path')
    const forward = `C:/acc/${'d'.repeat(LONG_PROFILE_THRESHOLD)}/`
    const app = fakeApp('C:\\unused')
    app.getPath = () => {
      throw new Error('explicit profile')
    }
    const prefixed = `\\\\?\\C:\\acc\\${'d'.repeat(LONG_PROFILE_THRESHOLD)}`
    expect(applyResolvedChromiumProfile(app, forward, 'win32')).toBe(prefixed)
    const head = '\\\\server\\share\\'
    const unc = `${head}${'u'.repeat(LONG_PROFILE_THRESHOLD - head.length)}`
    const fallback = fakeApp(unc)
    expect(applyResolvedChromiumProfile(fallback, undefined, 'win32')).toBe(`\\\\?\\UNC\\${unc.slice(2)}`)
    const mac = fakeApp(unc)
    expect(applyResolvedChromiumProfile(mac, undefined, 'darwin')).toBe(unc)
    expect(mac.calls).toEqual([])
  })

  it('prefixes a long logs directory after the profile and leaves a short one', async () => {
    const { applyResolvedChromiumProfile } = await import('./profile-path')
    const logs = `C:\\${'l'.repeat(LONG_PROFILE_THRESHOLD - 3)}`
    const long = fakeApp('C:\\short', logs)
    applyResolvedChromiumProfile(long, undefined, 'win32')
    expect(long.calls).toEqual([])
    expect(long.logCalls).toEqual([`\\\\?\\${logs}`])
    const short = fakeApp('C:\\short', 'C:\\logs')
    applyResolvedChromiumProfile(short, undefined, 'win32')
    expect(short.logCalls).toEqual([])
    const mac = fakeApp('C:\\short', logs)
    applyResolvedChromiumProfile(mac, undefined, 'darwin')
    expect(mac.logCalls).toEqual([])
  })
})

function fakeApp(initial: string, logs?: string): {
  calls: string[]
  logCalls: string[]
  getPath(name: string): string
  setPath(name: string, path: string): void
} {
  let current = initial
  const calls: string[] = []
  const logCalls: string[] = []
  return {
    calls,
    logCalls,
    getPath(name: string) {
      if (name === 'logs') {
        if (logs === undefined) throw new Error('unexpected logs')
        return logs
      }
      if (name !== 'userData') throw new Error(`unexpected ${name}`)
      return current
    },
    setPath(name: string, path: string) {
      if (name === 'logs') {
        logCalls.push(path)
        return
      }
      if (name !== 'userData') throw new Error(`unexpected ${name}`)
      calls.push(path)
      current = path
    }
  }
}
