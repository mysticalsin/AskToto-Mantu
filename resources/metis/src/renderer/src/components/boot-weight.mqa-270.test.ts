import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * MQA-270: the boot-weight wins that outlived the Local AI runtime. The renderer and installer halves of that
 * audit are still in the tree: the markdown subgraph stays out of the boot chunk, the shiki warm is an explicit
 * call rather than a module-load side effect, and the dead ORT wasm copy stays out of the asar.
 */
const loaded = vi.hoisted(() => ({ markdown: 0, highlighter: 0 }))

vi.mock('./Markdown', () => {
  loaded.markdown += 1
  return { Markdown: () => null }
})
vi.mock('shiki/core', () => ({
  createHighlighterCore: () => {
    loaded.highlighter += 1
    return new Promise(() => {})
  }
}))
vi.mock('shiki/engine/oniguruma', () => ({ createOnigurumaEngine: () => ({}) }))

describe('MQA-270 (B2): the markdown subgraph stays out of the boot chunk', () => {
  it('importing UpdateReadyToast does not load Markdown', async () => {
    const toast = await import('./UpdateReadyToast')

    expect(typeof toast.UpdateReadyToast).toBe('function')
    expect(loaded.markdown).toBe(0)
  })
})

describe('MQA-270 (B3): the shiki warm is an explicit call, not a module-load side effect', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('loading CodeBlock starts no highlighter; warmHighlighter does, once, when idle', async () => {
    const idle: Array<() => void> = []
    vi.stubGlobal('window', { requestIdleCallback: (cb: () => void) => idle.push(cb) })

    const codeBlock = await import('./CodeBlock')
    expect(loaded.highlighter).toBe(0)

    codeBlock.warmHighlighter()
    expect(loaded.highlighter).toBe(0)
    idle.forEach((run) => run())
    expect(loaded.highlighter).toBe(1)

    codeBlock.warmHighlighter()
    idle.forEach((run) => run())
    expect(loaded.highlighter).toBe(1)
  })
})

// A config pin only: it reads electron-builder.yml, not a built asar, so it guards the exclusion rule and not the
// packaged output.
describe('MQA-270 (B6): the dead ORT wasm copy stays out of the asar', () => {
  it('excludes the Vite-emitted duplicate, never the live resources/ort copy', () => {
    const builder = readFileSync(join(__dirname, '../../../../electron-builder.yml'), 'utf8')
    const files = builder
      .slice(builder.indexOf('\nfiles:'), builder.indexOf('\nasar:'))
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith('- '))
      .map((line) => line.slice(2).replace(/^'|'$/g, ''))

    expect(files).toContain('!out/renderer/assets/ort-wasm-*.wasm')
    expect(files.some((entry) => entry.startsWith('!resources/ort'))).toBe(false)
  })
})
