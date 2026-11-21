import { createRequire } from 'node:module'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(__dirname, '..')
const require = createRequire(import.meta.url)

type Entry = { from: string; to: string; filter?: string[] }
type Config = {
  extraResources?: Entry[]
  mac?: { extraResources?: Entry[]; x64ArchFiles?: string }
  win?: { extraResources?: Entry[] }
}
const { getConfig } = require('app-builder-lib/out/util/config/config.js') as {
  getConfig: (root: string, path: string, overrides?: object) => Promise<Config>
}

const REMOVED = /^(llama|local-llm|local-ai)(\/|$)/

function allEntries(config: Config): Entry[] {
  return [
    ...(config.extraResources ?? []),
    ...(config.mac?.extraResources ?? []),
    ...(config.win?.extraResources ?? [])
  ]
}

describe('the packaged payload carries no Local AI runtime or weights', () => {
  it.each([
    'electron-builder.yml',
    'electron-builder.win.yml'
  ])('%s ships nothing under llama, local-llm or local-ai', async (file) => {
    const entries = allEntries(await getConfig(root, file))
    expect(entries.length).toBeGreaterThan(0)
    expect(entries.filter((e) => REMOVED.test(e.to))).toEqual([])
    expect(entries.filter((e) => /resources\/(llama|local-llm|local-ai)/.test(e.from))).toEqual([])
    // MQA-243: the installer ships no local model weights or their licence, so no doc may claim one is bundled.
    expect(entries.filter((e) => (e.filter ?? []).some((f) => /\.gguf$/.test(f)))).toEqual([])
    expect(entries.filter((e) => /\.gguf$|LICENSE\.QWEN/.test(e.from))).toEqual([])
  })

  it.each([
    'electron-builder.yml',
    'electron-builder.win.yml'
  ])('%s still ships the speech models, the runtime libraries and the ffmpeg sidecar', async (file) => {
    const targets = allEntries(await getConfig(root, file)).map((e) => e.to)
    for (const expected of ['models', 'asr', 'ort', 'ffmpeg']) expect(targets).toContain(expected)
  })

  it('the universal mac build no longer lists llama among its identical-in-both-halves trees', async () => {
    const config = await getConfig(root, 'electron-builder.yml')
    expect(config.mac?.x64ArchFiles).toBeDefined()
    expect(config.mac?.x64ArchFiles).not.toMatch(/\bllama\b/)
  })
})
