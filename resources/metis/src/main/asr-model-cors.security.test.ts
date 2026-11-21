import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createAsrModelProtocolHandler } from './asr-model-protocol'

describe('METIS-07 model protocol CORS allowlist', () => {
  let root: string
  let resources: string
  const readLocal = vi.fn(async () => new Response('synthetic-model'))
  const handler = () => createAsrModelProtocolHandler({ resourcesRoot: resources, readLocal })

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'metis-cors-')))
    resources = join(root, 'resources')
    mkdirSync(join(resources, 'models'), { recursive: true })
    writeFileSync(join(resources, 'models', 'config.json'), 'synthetic-model')
    readLocal.mockClear()
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('does not use a wildcard allow-origin, and an evil Origin is not allowed', async () => {
    const fileUrl = 'asr-model://models/config.json'
    const sameApp = await handler()({ url: fileUrl })
    expect(sameApp.status).toBe(200)
    expect(sameApp.headers.get('access-control-allow-origin')).not.toBe('*')

    const evil = await handler()({
      url: fileUrl,
      headers: {
        get: (name: string) => (name.toLowerCase() === 'origin' ? 'https://evil.example' : null)
      }
    } as { url: string })
    const allow = evil.headers.get('access-control-allow-origin')
    expect(allow).not.toBe('*')
    expect(allow === null || allow !== 'https://evil.example').toBe(true)
    expect(dirname(fileUrl)).toBe('asr-model://models')
  })
})
