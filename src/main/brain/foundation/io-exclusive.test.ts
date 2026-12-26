import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const gate = vi.hoisted(() => ({ armed: false, planted: false }))

vi.mock('node:fs/promises', async () => {
  const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  return {
    ...real,
    stat: async (...args: Parameters<typeof real.stat>) => {
      if (gate.armed && String(args[0]).endsWith('raced.md')) {
        throw Object.assign(new Error('missing'), { code: 'ENOENT' })
      }
      return real.stat(...args)
    },
    writeFile: async (...args: Parameters<typeof real.writeFile>) => {
      const opts = args[2]
      const flag = opts && typeof opts === 'object' && 'flag' in opts ? String(opts.flag) : ''
      if (gate.armed && String(args[0]).endsWith('raced.md') && !gate.planted) {
        gate.planted = true
        await real.writeFile(args[0], 'KEEP')
        if (flag === 'wx') throw Object.assign(new Error('exists'), { code: 'EEXIST' })
      }
      return real.writeFile(...args)
    }
  }
})

import { writeText } from './io'

const roots: string[] = []

afterEach(async () => {
  gate.armed = false
  gate.planted = false
  while (roots.length) {
    const path = roots.pop()
    if (path) await rm(path, { recursive: true, force: true })
  }
})

describe('writeText exclusive create', () => {
  it('does not truncate a file that appears after the missing check', async () => {
    const root = await mkdtemp(join(tmpdir(), 'brain-wx-'))
    roots.push(root)
    const path = join(root, 'people', 'raced.md')
    gate.armed = true
    gate.planted = false
    await expect(writeText(path, 'NEW')).rejects.toThrow(/exists/)
    expect(await readFile(path, 'utf8')).toBe('KEEP')
  })

  it('still replaces a marker that is already on disk', async () => {
    const root = await mkdtemp(join(tmpdir(), 'brain-wx-'))
    roots.push(root)
    const path = join(root, 'marker.txt')
    await writeText(path, 'day-1\n')
    await writeText(path, 'day-2\n')
    expect(await readFile(path, 'utf8')).toBe('day-2\n')
  })
})
