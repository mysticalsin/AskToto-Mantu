/**
 * MQA-270 (B6) — the dead Vite ORT wasm must stay out of every shipped asar.
 *
 * electron-builder 26.15.3 concatenates the root `files` list and then the platform list
 * (`getFileMatchers` in app-builder-lib). Its filter walks that order and a later positive
 * glob re-includes a file an earlier `!` pattern dropped (`minimatchAll` in util/filter.ts).
 * `mac.files` and the Windows overlay both start with a positive `out` glob, so the root exclusion at
 * electron-builder.yml is not enough. The live copy is resources/ort/, pinned by
 * check-packaged-runtime. This test only reads the builder configs.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(__dirname, '..')
const DEAD_WASM = '!out/renderer/assets/ort-wasm-*.wasm'

function topLevelSection(source: string, key: string): string {
  const lines = source.split('\n')
  const start = lines.findIndex((line) => line === `${key}:`)
  if (start < 0) throw new Error(`missing top-level ${key}:`)
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^[A-Za-z]/.test(lines[i])) {
      end = i
      break
    }
  }
  return lines.slice(start, end).join('\n')
}

function expectDeadWasmExcludedAfterPositiveGlob(section: string, label: string): void {
  const exclusionAt = section.indexOf(DEAD_WASM)
  expect(exclusionAt, `${label} must repeat ${DEAD_WASM} after its own out/**/*`).toBeGreaterThan(-1)
  const lastPositive = section.lastIndexOf('- out/**/*')
  expect(lastPositive, `${label} has no out/**/* allow rule`).toBeGreaterThan(-1)
  expect(exclusionAt, `${label} exclusion is undone by a later out/**/*`).toBeGreaterThan(lastPositive)
  expect(section).not.toContain('!resources/ort')
}

describe('MQA-270 (B6) — platform file lists keep the dead ORT wasm out', () => {
  const builder = readFileSync(join(root, 'electron-builder.yml'), 'utf8')
  const win = readFileSync(join(root, 'electron-builder.win.yml'), 'utf8')

  it('keeps the root exclusion and does not exclude the live resources/ort copy', () => {
    expect(builder).toContain(DEAD_WASM)
    expect(builder).not.toContain('!resources/ort')
  })

  it('repeats the exclusion inside mac.files, after that list re-includes out/**/*', () => {
    expectDeadWasmExcludedAfterPositiveGlob(topLevelSection(builder, 'mac'), 'mac')
  })

  it('repeats the exclusion in the Windows allowlist, after that list re-includes out/**/*', () => {
    expectDeadWasmExcludedAfterPositiveGlob(topLevelSection(win, 'files'), 'win.files')
  })
})
