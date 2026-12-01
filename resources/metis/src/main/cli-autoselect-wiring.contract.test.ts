import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { autoSelectCli, type AutoSelectState } from './cli-autoselect'
import { fileOfferedStore } from './cli-autoselect-wiring'

const fault = vi.hoisted(() => ({
  dir: null as string | null,
  rename: false,
  midWrite: false,
  renames: [] as { from: string; to: string }[]
}))

vi.mock('electron')
vi.mock('./cli', () => ({ checkCliSession: () => Promise.resolve('missing') }))
vi.mock('./store', () => ({
  getAllowedProviders: () => null,
  getSettings: () => ({ cliConnected: {}, lastClickedCli: null, provider: 'cloudflare' }),
  setSettings: () => undefined
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const watched = (file: unknown): boolean => {
    if (typeof file !== 'string' || fault.dir === null) return false
    return file.startsWith(`${fault.dir}/`) || file.startsWith(`${fault.dir}\\`)
  }
  const crash = (message: string): Error => {
    const err = new Error(message) as NodeJS.ErrnoException
    err.code = 'EIO'
    return err
  }
  return {
    ...actual,
    writeFile: async (file: unknown, data: unknown, options?: unknown): Promise<void> => {
      if (fault.midWrite && watched(file)) {
        await actual.writeFile(file as string, '{')
        throw crash('crash mid-write')
      }
      await actual.writeFile(file as string, data as string, options as never)
    },
    rename: async (from: unknown, to: unknown): Promise<void> => {
      if (watched(from) || watched(to)) fault.renames.push({ from: String(from), to: String(to) })
      if (fault.rename && (watched(from) || watched(to))) throw crash('crash between write and rename')
      await actual.rename(from as string, to as string)
    }
  }
})

const read = (f: string): string => readFileSync(join(__dirname, f), 'utf8').replace(/\r\n/g, '\n')
const WIRING = read('cli-autoselect-wiring.ts')
const CORE = read('cli-autoselect.ts')
const INDEX = read('index.ts')

describe('P0 #2 wiring: detect at start and on open, never install', () => {
  it('uses the zero-token session probe (cliEnv scrubbing lives there), nothing that installs or signs in', () => {
    expect(WIRING).toMatch(/probe: checkCliSession/)
    for (const src of [WIRING, CORE]) {
      expect(src).not.toMatch(/\b(installCli|setupCli|loginCli|testCli|runCliStream|connectCliSession)\b/)
      expect(src).not.toMatch(/child_process|spawn\(|execFile/)
    }
  })

  it('runs at every launch whether or not a CLI is already connected, before the prewarm reads the flags', () => {
    const at = INDEX.indexOf("bootWork.run('warmCliSessions'")
    const block = INDEX.slice(at, at + 900)
    expect(block).toMatch(/await autoSelectCliSessions\(\)/)
    expect(block.indexOf('autoSelectCliSessions')).toBeLessThan(block.indexOf("s0.cliConnected['claude-cli']"))
    expect(block).toMatch(/notifySettingsChanged\(\)/)
  })

  it('runs when Settings > AI or the onboarding setup row asks (the verify handler), behind the same auth gate', () => {
    const at = INDEX.indexOf('ipcMain.handle(IPC.cliVerifySessions')
    const block = INDEX.slice(at, at + 420)
    expect(block.indexOf('requireAuth()')).toBeLessThan(block.indexOf('autoSelectCliSessions()'))
    expect(block.indexOf('autoSelectCliSessions()')).toBeLessThan(block.indexOf('verifyCliSessions()'))
  })

  it('is single-flighted and never rejects', () => {
    expect(WIRING).toMatch(/if \(inflight\) return inflight/)
    expect(WIRING).toMatch(/\.catch\(\(\) => false\)/)
  })
})

describe('offered CLI memory is replaced whole, or the previous file stays', () => {
  let dir: string
  let file: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cli-offer-'))
    file = join(dir, 'cli-autoselect.json')
    fault.dir = null
    fault.rename = false
    fault.midWrite = false
    fault.renames = []
  })

  afterEach(() => {
    fault.dir = null
    fault.rename = false
    fault.midWrite = false
    fault.renames = []
    rmSync(dir, { recursive: true, force: true })
  })

  it('a throw between write and rename leaves the previous file content readable', async () => {
    const previous = '["claude-cli"]\n'
    writeFileSync(file, previous)
    fault.dir = dir
    fault.rename = true
    const store = fileOfferedStore(file)
    await expect(store.add('codex-cli')).resolves.toBeUndefined()
    expect(readFileSync(file, 'utf8')).toBe(previous)
    expect(readFileSync(`${file}.tmp`, 'utf8')).toBe('["claude-cli","codex-cli"]')
    expect(await store.has('claude-cli')).toBe(true)
    expect(await store.has('codex-cli')).toBe(false)
  })

  it('a throw between write and rename leaves an offer in place when forgetting it fails', async () => {
    const previous = '["claude-cli","codex-cli"]'
    writeFileSync(file, previous)
    fault.dir = dir
    fault.rename = true
    const store = fileOfferedStore(file)
    await expect(store.delete('claude-cli')).resolves.toBeUndefined()
    expect(readFileSync(file, 'utf8')).toBe(previous)
    expect(readFileSync(`${file}.tmp`, 'utf8')).toBe('["codex-cli"]')
    expect(await store.has('claude-cli')).toBe(true)
    expect(await store.has('codex-cli')).toBe(true)
  })

  it('a crash mid-write leaves the previous file', async () => {
    const previous = '["claude-cli"]'
    writeFileSync(file, previous)
    fault.dir = dir
    fault.midWrite = true
    const store = fileOfferedStore(file)
    await expect(store.add('codex-cli')).resolves.toBeUndefined()
    expect(readFileSync(file, 'utf8')).toBe(previous)
    expect(await store.has('claude-cli')).toBe(true)
    expect(await store.has('codex-cli')).toBe(false)
    expect(readFileSync(`${file}.tmp`, 'utf8')).toBe('{')
  })

  it('a successful save then read round-trips the set, and a missing file means nothing offered', async () => {
    const absent = join(dir, 'absent.json')
    const missing = fileOfferedStore(absent)
    expect(await missing.has('claude-cli')).toBe(false)
    expect(await missing.has('codex-cli')).toBe(false)
    expect(await missing.has('gemini-cli')).toBe(false)
    expect(existsSync(absent)).toBe(false)

    fault.dir = dir
    const store = fileOfferedStore(file)
    expect(await store.has('claude-cli')).toBe(false)
    await store.add('gemini-cli')
    await store.add('codex-cli')
    await store.add('claude-cli')
    expect(readFileSync(file, 'utf8')).toBe('["claude-cli","codex-cli","gemini-cli"]')
    expect(existsSync(`${file}.tmp`)).toBe(false)
    expect(await store.has('claude-cli')).toBe(true)
    expect(await store.has('codex-cli')).toBe(true)
    expect(await store.has('gemini-cli')).toBe(true)
    const remembered = fileOfferedStore(file)
    expect(await remembered.has('claude-cli')).toBe(true)
    expect(await remembered.has('codex-cli')).toBe(true)
    expect(await remembered.has('gemini-cli')).toBe(true)
    expect(fault.renames).toEqual([
      { from: `${file}.tmp`, to: file },
      { from: `${file}.tmp`, to: file },
      { from: `${file}.tmp`, to: file }
    ])
    await store.delete('claude-cli')
    expect(readFileSync(file, 'utf8')).toBe('["codex-cli","gemini-cli"]')
    expect(await store.has('claude-cli')).toBe(false)
    expect(await store.has('codex-cli')).toBe(true)
    const reopened = fileOfferedStore(file)
    expect(await reopened.has('codex-cli')).toBe(true)
    expect(await reopened.has('gemini-cli')).toBe(true)
    expect(await reopened.has('claude-cli')).toBe(false)
    await store.delete('codex-cli')
    await store.delete('gemini-cli')
    expect(readFileSync(file, 'utf8')).toBe('[]')
    expect(await store.has('codex-cli')).toBe(false)
    expect(await store.has('gemini-cli')).toBe(false)
  })

  it('a later successful save publishes the offer after a crashed rename', async () => {
    writeFileSync(file, '["claude-cli"]')
    fault.dir = dir
    fault.rename = true
    const store = fileOfferedStore(file)
    await store.add('codex-cli')
    expect(readFileSync(file, 'utf8')).toBe('["claude-cli"]')
    fault.rename = false
    fault.renames = []
    await store.add('codex-cli')
    expect(readFileSync(file, 'utf8')).toBe('["claude-cli","codex-cli"]')
    expect(existsSync(`${file}.tmp`)).toBe(false)
    expect(fault.renames).toEqual([{ from: `${file}.tmp`, to: file }])
    expect(await store.has('claude-cli')).toBe(true)
    expect(await store.has('codex-cli')).toBe(true)
  })

  it('a throw between write and rename leaves a malformed file untouched', async () => {
    writeFileSync(file, '{')
    fault.dir = dir
    fault.rename = true
    const store = fileOfferedStore(file)
    await store.add('claude-cli')
    expect(readFileSync(file, 'utf8')).toBe('{')
    expect(await store.has('claude-cli')).toBe(false)
    expect(readFileSync(`${file}.tmp`, 'utf8')).toBe('["claude-cli"]')
  })

  it('a throw between write and rename leaves an empty file empty', async () => {
    writeFileSync(file, '')
    fault.dir = dir
    fault.rename = true
    const store = fileOfferedStore(file)
    await expect(store.add('claude-cli')).resolves.toBeUndefined()
    expect(readFileSync(file, 'utf8')).toBe('')
    expect(await store.has('claude-cli')).toBe(false)
    expect(readFileSync(`${file}.tmp`, 'utf8')).toBe('["claude-cli"]')
  })

  it('a throw between write and rename leaves a non-array file untouched', async () => {
    const previous = '{"remembered":false}'
    writeFileSync(file, previous)
    fault.dir = dir
    fault.rename = true
    const store = fileOfferedStore(file)
    await expect(store.add('codex-cli')).resolves.toBeUndefined()
    expect(readFileSync(file, 'utf8')).toBe(previous)
    expect(await store.has('codex-cli')).toBe(false)
    expect(readFileSync(`${file}.tmp`, 'utf8')).toBe('["codex-cli"]')
  })

  it('a successful save replaces a torn file and a later read remembers the offer', async () => {
    writeFileSync(file, '{')
    fault.dir = dir
    const store = fileOfferedStore(file)
    expect(await store.has('claude-cli')).toBe(false)
    await store.add('claude-cli')
    expect(readFileSync(file, 'utf8')).toBe('["claude-cli"]')
    expect(existsSync(`${file}.tmp`)).toBe(false)
    expect(fault.renames).toEqual([{ from: `${file}.tmp`, to: file }])
    expect(await fileOfferedStore(file).has('claude-cli')).toBe(true)
  })

  it('a crash mid-write does not offer a disconnected CLI again', async () => {
    writeFileSync(file, '["claude-cli"]')
    fault.dir = dir
    fault.midWrite = true
    const offered = fileOfferedStore(file)
    await expect(offered.add('codex-cli')).resolves.toBeUndefined()
    fault.midWrite = false
    const state: AutoSelectState = {
      cliConnected: { 'claude-cli': false },
      lastClickedCli: null,
      provider: 'cloudflare'
    }
    await autoSelectCli({
      probe: async () => 'live',
      read: () => ({
        cliConnected: { ...state.cliConnected },
        lastClickedCli: state.lastClickedCli,
        provider: state.provider
      }),
      write: (patch) => {
        if (patch.cliConnected) state.cliConnected = patch.cliConnected
        if ('lastClickedCli' in patch) state.lastClickedCli = patch.lastClickedCli ?? null
        if (patch.provider) state.provider = patch.provider
      },
      offered,
      allowed: () => null
    })
    expect(state.cliConnected['claude-cli']).toBe(false)
    expect(await offered.has('claude-cli')).toBe(true)
    expect(state.cliConnected['codex-cli']).toBe(true)
  })

  it('a save replaces a symlink instead of writing through it', async () => {
    const target = join(dir, 'target.json')
    writeFileSync(target, '["claude-cli"]')
    symlinkSync(target, file, process.platform === 'win32' ? 'file' : undefined)
    fault.dir = dir
    const store = fileOfferedStore(file)
    await store.add('codex-cli')
    expect(readFileSync(target, 'utf8')).toBe('["claude-cli"]')
    expect(readFileSync(file, 'utf8')).toBe('["claude-cli","codex-cli"]')
    expect(lstatSync(file).isSymbolicLink()).toBe(false)
    expect(existsSync(`${file}.tmp`)).toBe(false)
  })
})
