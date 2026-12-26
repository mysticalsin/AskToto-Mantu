/**
 * The production build rewrites a few heavy SDK imports into lazy require() accessors. Unit tests and tsc
 * never see that rewrite, so these cases run the real plugin transform from electron.vite.config.ts.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { transformSync } from 'esbuild'
import { describe, expect, it } from 'vitest'
import config, { LAZY_SDK_IMPORTS } from '../../electron.vite.config'

type Transform = (code: string, id: string) => string | null

const root = resolve(__dirname, '../..')
const { plugins, build } = (
  config as unknown as {
    main: {
      plugins: Array<{ name: string; transform: Transform }>
      build: { externalizeDeps: { exclude: string[] }; rollupOptions: { input: Record<string, string> } }
    }
  }
).main
const plugin = plugins.find((p) => p.name === 'metis-lazy-heavy-main-sdks')!

// The file list comes from the config, so a file that moves breaks the build and this test in one place.
const handled = Object.entries(LAZY_SDK_IMPORTS).map(
  ([suffix, imports]) => [suffix.slice(1), imports.flatMap((sdk) => Object.keys(sdk.values))] as const
)

/** Names used as values with nothing to bind them: esbuild's `define` replaces exactly those references. */
function unboundNames(code: string, names: string[]): string[] {
  const define = Object.fromEntries(names.map((name) => [name, `__unbound__${name}`]))
  const out = transformSync(code, { loader: 'ts', define }).code
  return names.filter((name) => new RegExp(`__unbound__${name}\\b`).test(out))
}

const openaiId = resolve(root, handled.find(([, names]) => names.includes('OpenAI'))![0])

describe('lazy heavy main SDKs build transform', () => {
  it('handles every file that lazy loads an SDK', () => {
    expect(handled.length).toBe(7)
  })

  it.each(handled)('%s keeps no undeclared SDK name and no eager SDK import', (file, names) => {
    const out = plugin.transform(readFileSync(resolve(root, file), 'utf8'), resolve(root, file))!
    expect(unboundNames(out, names)).toEqual([])
    const js = transformSync(out, { loader: 'ts' }).code
    expect(js).not.toMatch(
      /^import [^\n]*from ["'](openai|@anthropic-ai\/sdk|@dust-tt\/client|@modelcontextprotocol\/)/m
    )
  })

  it.each([
    ['openai', 'OpenAI'],
    ['@anthropic-ai/sdk', 'Anthropic']
  ])('builds %s into one file and asks for that file, not for the hundred of the package', (library, name) => {
    const [file] = handled.find(([, names]) => names.includes(name))!
    const out = plugin.transform(readFileSync(resolve(root, file), 'utf8'), resolve(root, file))!
    const asked = /=> \{ const m = require\('\.\/(libraries\/[a-z]+)\.js'\)/.exec(out)?.[1]
    expect(asked && build.rollupOptions.input[asked]).toBe(library)
    expect(build.externalizeDeps.exclude).toContain(library)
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

  // A made-up module beside the real one: it is never read, only named.
  const newFileId = openaiId.replace('openai', 'another-provider')

  it.each([
    [
      'a second import next to the handled line',
      openaiId,
      "import OpenAI from 'openai'\nimport { toFile } from 'openai'\nexport const a = [new OpenAI(), toFile]\n"
    ],
    [
      'a multi-line import in a new file',
      newFileId,
      "import {\n  McpError,\n  ErrorCode\n} from '@modelcontextprotocol/sdk/types.js'\nexport const a = [McpError, ErrorCode]\n"
    ],
    ['a side-effect import', newFileId, "import '@dust-tt/client'\n"],
    ['a star re-export', newFileId, "export * from '@anthropic-ai/sdk'\n"],
    ['a named re-export of a subpath', newFileId, "export { toFile } from 'openai/uploads'\n"]
  ])('fails the build on %s, saying what to change', (_case, id, source) => {
    expect(() => plugin.transform(source, id)).toThrow(
      /src\/main\/llm\/.*(openai|@anthropic-ai|@dust-tt|@modelcontextprotocol).*LAZY_SDK_IMPORTS in electron\.vite\.config\.ts/
    )
  })

  it('says which forms it handles when a value use is left', () => {
    const source = "import OpenAI from 'openai'\nexport const Err = OpenAI.APIError\n"
    expect(() => plugin.transform(source, openaiId)).toThrow(
      /LAZY_SDK_IMPORTS in electron\.vite\.config\.ts.*new X\(.*instanceof X.*'mock' in X.*X\(/
    )
  })

  it('leaves type imports, comments and strings in other files alone', () => {
    const source =
      "// import OpenAI from 'openai'\nimport type OpenAI from 'openai'\nimport { type ClientOptions } from 'openai'\nexport type { APIError } from 'openai'\nexport const id: OpenAI | ClientOptions | string = 'openai'\n"
    expect(plugin.transform(source, newFileId)).toBe(null)
  })

  it('rewrites the real import line, not a comment that quotes it', () => {
    const source =
      "// import OpenAI from 'openai'\nimport OpenAI from 'openai'\nexport const make = () => new OpenAI()\n"
    const out = plugin.transform(source, openaiId)!
    expect(out).toContain("// import OpenAI from 'openai'\nimport type OpenAI from 'openai'\n")
  })
})
