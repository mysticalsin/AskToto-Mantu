import { afterEach, describe, expect, it, vi } from 'vitest'
import { promises as fs, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Settings } from '@shared/ipc'
import { readEntityNamesForAsr } from './entity-names'

vi.mock('electron')

describe('ASR entity-name preload', () => {
  const folders: string[] = []
  afterEach(() => {
    vi.restoreAllMocks()
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
  })

  function setup(): { settings: Settings; folder: string } {
    const folder = mkdtempSync(join(tmpdir(), 'metis-entity-names-'))
    folders.push(folder)
    return { settings: { meetingsFolder: folder } as Settings, folder }
  }

  it('returns names from the real person/account files without modifying them', async () => {
    const { settings, folder } = setup()
    const personDir = join(folder, '.brain', 'entities', 'person')
    const accountDir = join(folder, '.brain', 'entities', 'account')
    mkdirSync(personDir, { recursive: true })
    mkdirSync(accountDir, { recursive: true })
    const person = join(personDir, 'alex.json')
    const account = join(accountDir, 'acme.json')
    const duplicate = join(accountDir, 'alex.json')
    writeFileSync(person, '{"name":"Alex Martin"}')
    writeFileSync(account, '{"name":"Acme"}')
    writeFileSync(duplicate, '{"name":"Alex Martin"}')

    expect(await readEntityNamesForAsr(settings)).toEqual({ names: ['Alex Martin', 'Acme'] })
    expect(await fs.readFile(person, 'utf8')).toBe('{"name":"Alex Martin"}')
    expect(await fs.readFile(account, 'utf8')).toBe('{"name":"Acme"}')
  })

  it('lets the event loop and renderer proceed when one cloud-backed read never settles', async () => {
    const { settings, folder } = setup()
    const personDir = join(folder, '.brain', 'entities', 'person')
    mkdirSync(personDir, { recursive: true })
    const ready = join(personDir, 'ready.json')
    const cloudOnly = join(personDir, 'slow.json')
    writeFileSync(ready, '{"name":"Alex Martin"}')
    writeFileSync(cloudOnly, '{"name":"Cloud Placeholder"}')

    const actualReadFile = fs.readFile.bind(fs)
    let release!: () => void
    const held = new Promise<Buffer>((resolve) => {
      release = () => resolve(Buffer.from('{"name":"Cloud Placeholder"}'))
    })
    vi.spyOn(fs, 'readFile').mockImplementation(((path: string, options?: unknown) =>
      path === cloudOnly ? held : actualReadFile(path, options as BufferEncoding)) as typeof fs.readFile)

    let eventLoopTicked = false
    setTimeout(() => { eventLoopTicked = true }, 10)
    const started = performance.now()
    try {
      const result = await readEntityNamesForAsr(settings)
      expect(result.names).toContain('Alex Martin')
      expect(result.names).not.toContain('Cloud Placeholder')
      expect(eventLoopTicked).toBe(true)
      expect(performance.now() - started).toBeLessThan(2000)
    } finally {
      release()
    }
  })
})
