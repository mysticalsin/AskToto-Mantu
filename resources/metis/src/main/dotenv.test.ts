import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const access = vi.hoisted(() => vi.fn(async (_path: string): Promise<void> => undefined))
const readFile = vi.hoisted(() => vi.fn(async (_path: string, _encoding?: string): Promise<string> => ''))

vi.mock('node:fs/promises', () => ({
  access: (path: string) => access(path),
  readFile: (path: string, encoding?: string) => readFile(path, encoding)
}))

import { loadDotEnv } from './dotenv'

const KEY = 'METIS_DOTENV_PROBE'

describe('loadDotEnv', () => {
  afterEach(() => {
    delete process.env[KEY]
    access.mockReset()
    readFile.mockReset()
  })

  it('does not read a later .env when an earlier one exists but cannot be read', async () => {
    const appPath = '/tmp/metis-dotenv-app'
    const first = join(process.cwd(), '.env')
    const second = join(appPath, '.env')
    const denied = Object.assign(new Error('denied'), { code: 'EACCES' })
    access.mockImplementation(async (path: string) => {
      if (path === first) throw denied
    })
    readFile.mockImplementation(async (path: string) => {
      if (path === first) throw denied
      if (path === second) return `${KEY}=from-app\n`
      throw Object.assign(new Error('missing'), { code: 'ENOENT' })
    })
    delete process.env[KEY]
    await loadDotEnv(appPath)
    expect(process.env[KEY]).toBeUndefined()
  })
})
