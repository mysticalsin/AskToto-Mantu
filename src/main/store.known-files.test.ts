/**
 * The running app (answerFromMemory): settings, company policy and stored keys are answered from memory and the disk
 * is looked at in the background. infra/storage/known-files.ts keeps state, so every case imports fresh modules.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** The profile's disk as the code under test sees it: what it was asked, and whether it answers. */
const disk = vi.hoisted(() => ({ root: '', sync: [] as string[], later: [] as string[], hung: false }))
/** The machine policy. `boundaryFails`: the authority boundary's own reading gets no answer. */
const machine = vi.hoisted(() => ({
  text: null as string | null,
  state: 'absent' as 'absent' | 'present' | 'unknown',
  hung: false,
  boundaryFails: false
}))

vi.mock('electron')
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  const counted = <F>(real: F): F =>
    ((path: unknown, ...rest: unknown[]): unknown => {
      if (disk.root && String(path).startsWith(disk.root)) disk.sync.push(String(path))
      return (real as unknown as (...args: unknown[]) => unknown)(path, ...rest)
    }) as unknown as F
  return {
    ...actual,
    existsSync: counted(actual.existsSync),
    statSync: counted(actual.statSync),
    lstatSync: counted(actual.lstatSync),
    openSync: counted(actual.openSync),
    readFileSync: counted(actual.readFileSync),
    readdirSync: counted(actual.readdirSync)
  }
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const counted = <F>(real: F): F =>
    ((path: unknown, ...rest: unknown[]): unknown => {
      if (disk.root && String(path).startsWith(disk.root)) {
        disk.later.push(String(path))
        if (disk.hung) return new Promise<never>(() => {})
      }
      return (real as unknown as (...args: unknown[]) => unknown)(path, ...rest)
    }) as unknown as F
  return { ...actual, stat: counted(actual.stat), readFile: counted(actual.readFile) }
})
vi.mock('./win-security', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./win-security')>()
  const now = () => ({ text: machine.text, state: machine.state })
  return {
    ...actual,
    adminManagedConfigPath: () => '/nonexistent/metis-test/managed-config.json',
    readMachinePolicy: now,
    lookAtMachinePolicy: async () => (machine.hung ? new Promise<never>(() => {}) : now()),
    readTrustedAdminManaged: () => machine.text,
    readManagedPolicyAuthorityFile: async (path: string, maxBytes?: number, requireAdminTrust?: boolean) => {
      if (!requireAdminTrust) return actual.readManagedPolicyAuthorityFile(path, maxBytes)
      if (machine.boundaryFails) return { status: 'invalid' as const }
      return machine.text === null
        ? { status: 'absent' as const }
        : { status: 'present' as const, bytes: Buffer.from(machine.text) }
    }
  }
})

let userData = ''
let clock = 0
const settingsFile = (): string => join(userData, 'settings.json')

/** A write from outside the app, with a time stamp that cannot be mistaken for the one before. */
function writeOutside(temperature: number, secondsAhead: number): void {
  writeFileSync(settingsFile(), JSON.stringify({ temperature }))
  const at = new Date(Date.now() + secondsAhead * 1_000)
  utimesSync(settingsFile(), at, at)
}

async function runningApp() {
  vi.resetModules()
  const { app } = await import('electron')
  vi.mocked(app.getPath).mockImplementation(() => userData)
  const { answerFromMemory } = await import('./infra/storage/known-files')
  const store = await import('./store')
  const { getPublishedSettingsObservation } = await import('./settings-observation')
  answerFromMemory()
  return { ...store, getPublishedSettingsObservation }
}

/** Makes what is known old, asks, and waits for the background look to land. */
async function afterTheLook(ask: () => void, expected: () => void): Promise<void> {
  clock += 1_500
  ask()
  await vi.waitFor(expected, { interval: 5, timeout: 15_000 })
}

beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'metis-known-'))
  Object.assign(disk, { root: userData, sync: [], later: [], hung: false })
  Object.assign(machine, { text: null, state: 'absent', hung: false, boundaryFails: false })
  clock = 10_000
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  // A developer's exported key would count as a stored one.
  for (const name of Object.keys(process.env))
    if (name.endsWith('_API_KEY') || name === 'METIS_PROXY_KEY') vi.stubEnv(name, undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  disk.root = ''
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(userData, { recursive: true, force: true })
})

describe('settings in the running app', () => {
  it('a hundred reads ask the disk at most once, and our own save counts at once', async () => {
    writeOutside(0.1, 0)
    const { getSettings, setSettings } = await runningApp()
    expect(getSettings().temperature).toBe(0.1)

    disk.sync = []
    for (let i = 0; i < 100; i++) getSettings()
    clock += 1_500
    for (let i = 0; i < 100; i++) getSettings()
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(disk.sync).toEqual([])
    expect(disk.later.filter((path) => path === settingsFile()).length).toBeLessThanOrEqual(1)
    expect(setSettings({ temperature: 0.2 }).temperature).toBe(0.2)
    expect(getSettings().temperature).toBe(0.2)
  })

  it('a write from outside counts once the background look has landed', async () => {
    writeOutside(0.1, 0)
    const { getSettings } = await runningApp()
    getSettings()

    writeOutside(0.8, 10)
    expect(getSettings().temperature).toBe(0.1)

    await afterTheLook(getSettings, () => expect(getSettings().temperature).toBe(0.8))
  })

  it('keeps what is known, without waiting, while the disk gives no answer', async () => {
    writeOutside(0.1, 0)
    const { getSettings } = await runningApp()
    getSettings()

    disk.hung = true
    machine.hung = true
    writeOutside(0.8, 10)
    disk.sync = []
    clock += 1_500
    for (let i = 0; i < 100; i++) expect(getSettings().temperature).toBe(0.1)
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(getSettings().temperature).toBe(0.1)
    expect(disk.sync).toEqual([])
    expect(disk.later.length).toBeGreaterThan(0)
  })
})

describe('the company policy in the running app', () => {
  const policy = (temperature: number): string => JSON.stringify({ temperature, locked: ['temperature'] })
  const set = (text: string | null, state: 'absent' | 'present'): void => {
    Object.assign(machine, { text, state })
  }

  it('applies a policy that appears, changes and goes away, and fails closed on a file it must not honor', async () => {
    writeOutside(0.5, 0)
    const { getSettings, getPublishedSettingsObservation, managedPolicyAuthority } = await runningApp()
    const readable = (): boolean | undefined => getPublishedSettingsObservation()?.readable
    expect(getSettings().temperature).toBe(0.5)

    // A file is there without a text to honor: nothing but its state tells it from no file.
    set(null, 'present')
    await afterTheLook(getSettings, () => {
      getSettings()
      expect(readable()).toBe(false)
    })
    expect(managedPolicyAuthority.adminUsable).toBe(false)

    set(policy(0.3), 'present')
    await afterTheLook(getSettings, () => expect(getSettings().temperature).toBe(0.3))
    expect(readable()).toBe(true)

    set(policy(0.6), 'present')
    await afterTheLook(getSettings, () => expect(getSettings().temperature).toBe(0.6))

    set(null, 'absent')
    await afterTheLook(getSettings, () => expect(getSettings().temperature).toBe(0.5))
    expect(readable()).toBe(true)
  })

  it('a boundary that gets no answer is refused and leaves the policy applied for the next reader', async () => {
    writeOutside(0.5, 0)
    set(policy(0.3), 'present')
    const { getSettings, readSettingsAtAuthorityBoundary, getPublishedSettingsObservation } = await runningApp()
    expect(getSettings().temperature).toBe(0.3)

    machine.boundaryFails = true
    expect((await readSettingsAtAuthorityBoundary()).readable).toBe(false)

    expect(getSettings().temperature).toBe(0.3)
    expect(getPublishedSettingsObservation()?.readable).toBe(true)
  })
})

describe('stored keys in the running app', () => {
  it('a saved key counts in the very next settings, a removed one no longer does', async () => {
    writeOutside(0.1, 0)
    const { getSettings, setApiKey, clearApiKey } = await runningApp()
    expect(getSettings().provider).toBe('anthropic')

    setApiKey('openai', 'fixture-value')
    expect(getSettings().provider).toBe('openai')

    clearApiKey('openai')
    expect(getSettings().provider).toBe('anthropic')
  })
})
