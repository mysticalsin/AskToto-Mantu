/**
 * The production build rewrites a few heavy SDK imports into lazy require() accessors. Unit tests and tsc
 * never see that rewrite, so these cases run the real plugin transform from electron.vite.config.ts.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { transformSync } from 'esbuild'
import { describe, expect, it } from 'vitest'
import config from '../../electron.vite.config'

type Transform = (code: string, id: string) => string | null

const root = resolve(__dirname, '../..')
const plugins = (config as unknown as { main: { plugins: Array<{ name: string; transform: Transform }> } }).main.plugins
const plugin = plugins.find((p) => p.name === 'metis-lazy-heavy-main-sdks')!

const handled: Array<[string, string[]]> = [
  ['src/main/llm/openai.ts', ['OpenAI']],
  ['src/main/llm/anthropic.ts', ['Anthropic']],
  ['src/main/llm/dust-client.ts', ['DustAPI']],
  ['src/main/mcp/mcpClient.ts', ['Client', 'StreamableHTTPClientTransport']],
  ['src/main/features/brain-connections/local-program.ts', ['Client']],
  ['src/main/features/custom-mcp/wire.ts', ['Client']],
  ['src/main/features/custom-mcp/stdio-transport.ts', ['ReadBuffer', 'serializeMessage']]
]

/** Names used as values with nothing to bind them: esbuild's `define` replaces exactly those references. */
function unboundNames(code: string, names: string[]): string[] {
  const define = Object.fromEntries(names.map((name) => [name, `__unbound__${name}`]))
  const out = transformSync(code, { loader: 'ts', define }).code
  return names.filter((name) => new RegExp(`__unbound__${name}\\b`).test(out))
}

const openaiId = resolve(root, 'src/main/llm/openai.ts')

describe('lazy heavy main SDKs build transform', () => {
  it.each(handled)('%s keeps no undeclared SDK name and no eager SDK import', (file, names) => {
    const out = plugin.transform(readFileSync(resolve(root, file), 'utf8'), resolve(root, file))!
    expect(unboundNames(out, names)).toEqual([])
    const js = transformSync(out, { loader: 'ts' }).code
    expect(js).not.toMatch(/^import [^\n]*from ["'](openai|@anthropic-ai\/sdk|@dust-tt\/client|@modelcontextprotocol\/)/m)
  })

  it('keeps `instanceof OpenAI.APIError` working, loading the SDK only when the check runs', () => {
    const source = "import OpenAI from 'openai'\nexport const isApi = (e: unknown) => e instanceof OpenAI.APIError\n"
    const js = transformSync(plugin.transform(source, openaiId)!, { loader: 'ts', format: 'cjs' }).code
    class APIError extends Error {}
    const loaded: string[] = []
    const module = { exports: {} as { isApi: (e: unknown) => boolean } }
    new Function('require', 'module', 'exports', js)(
      (id: string) => {
        loaded.push(id)
        return { default: { APIError } }
      },
      module,
      module.exports
    )
    expect(loaded).toEqual([])
    expect(module.exports.isApi(new APIError())).toBe(true)
    expect(module.exports.isApi(new Error('x'))).toBe(false)
  })

  it('fails the build, naming file and name, on a value use it does not rewrite', () => {
    const source = "import OpenAI from 'openai'\nexport const Err = OpenAI.APIError\n"
    expect(() => plugin.transform(source, openaiId)).toThrow(/llm\/openai\.ts.*OpenAI/)
  })

  it('fails the build when an expected import line is not found', () => {
    const source = "import OpenAI, { APIError } from 'openai'\nexport const a = [OpenAI, APIError]\n"
    expect(() => plugin.transform(source, openaiId)).toThrow(/llm\/openai\.ts.*import OpenAI from 'openai'/)
  })
})
