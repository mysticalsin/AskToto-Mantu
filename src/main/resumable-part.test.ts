import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { continuesPart, openResumablePart, proxyFetch } from './resumable-part'

let dir = ''

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('a cut download whose next reply does not continue it', () => {
  it('starts over on the try after, instead of failing the same way for good', async () => {
    dir = await mkdtemp(join(tmpdir(), 'metis-part-'))
    const path = join(dir, 'model.part')
    await writeFile(path, 'abcd')
    const part = await openResumablePart(path, 10)
    const reply = new Response('x', { status: 206, headers: { 'content-range': 'bytes 0-9/10' } })

    await expect(async () => continuesPart(reply, part)).rejects.toThrow('HTTP 206')
    expect((await openResumablePart(path, 10)).have).toBe(0)
  })
})

describe('the fetch the two device installers download with', () => {
  it('honours a proxy named only in the environment, which the system fetch does not know', async () => {
    const env = vi.fn(async () => new Response('env'))
    const system = vi.fn(async () => new Response('system'))
    vi.stubGlobal('fetch', env)
    vi.stubEnv('HTTPS_PROXY', '')
    vi.stubEnv('https_proxy', '')
    vi.stubEnv('HTTP_PROXY', '')
    vi.stubEnv('http_proxy', '')
    vi.stubEnv('ALL_PROXY', '')
    vi.stubEnv('all_proxy', '')
    await proxyFetch(system)('https://models.example.test/file')
    vi.stubEnv('HTTPS_PROXY', 'http://proxy.example.test:8080')
    await proxyFetch(system)('https://models.example.test/file')
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    expect(system).toHaveBeenCalledTimes(1)
    expect(env).toHaveBeenCalledTimes(1)
  })

  it('stays on the system fetch with only ALL_PROXY set, which the main-process fetch cannot use', async () => {
    const env = vi.fn(async () => new Response('env'))
    const system = vi.fn(async () => new Response('system'))
    vi.stubGlobal('fetch', env)
    for (const name of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']) vi.stubEnv(name, '')
    vi.stubEnv('ALL_PROXY', 'http://proxy.example.test:8080')
    await proxyFetch(system)('https://models.example.test/file')
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    expect(system).toHaveBeenCalledTimes(1)
    expect(env).not.toHaveBeenCalled()
  })
})
