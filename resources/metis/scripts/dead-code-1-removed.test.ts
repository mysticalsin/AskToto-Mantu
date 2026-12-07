import { closeSync, existsSync, openSync, readSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** Whole files no entry, test, package script, CI workflow, or path load reaches. */
const removedFiles = [
  'scripts/perf/build-driver.mjs',
  'scripts/perf/cli-latency-driver.ts',
  'scripts/perf/electron-stub.mjs',
  'operator/scripts/build-css.mjs',
  'operator/scripts/seed-dev.mjs',
  'scripts/qa/probe.mjs'
]

/**
 * Exported names that occur in no other file. The declaration is the only hit,
 * so nothing imports them and nothing in the file calls them.
 */
const removedExports: Array<[string, string]> = [
  ['src/main/application-intents.ts', 'ApplicationListIntent'],
  ['src/main/application-intents.ts', 'ApplicationOpenIntent'],
  ['src/main/application-intents.ts', 'ApplicationFocusIntent'],
  ['src/main/application-intents.ts', 'ApplicationQuitIntent'],
  ['src/main/llm/openai.ts', 'resetOpenAICacheSupportForTests'],
  ['src/main/llm/openai.ts', 'markOpenAICacheUnsupportedForTests'],
  ['src/main/mode-skills.ts', 'setModeSkillsLockForTests'],
  ['src/main/mode-skills.ts', 'getModeSkillsOverlayRoot'],
  ['src/shared/mode-skills.ts', 'expectedSkillIds'],
  ['src/shared/mode-skills.ts', 'bumpSkillVersion'],
  ['src/shared/mode-skills.ts', 'setSkillHeaderVersion'],
  ['operator/src/charts.ts', 'dualLine'],
  ['operator/src/charts.ts', 'stackedTokens'],
  ['operator/src/charts.ts', 'heatmapGrid'],
  ['operator/src/charts.ts', 'blueArea']
]

function readText(rel: string): string {
  const fd = openSync(join(root, rel), 'r')
  try {
    const chunks: Buffer[] = []
    const buf = Buffer.alloc(1 << 16)
    let n = 0
    while ((n = readSync(fd, buf, 0, buf.length, null)) > 0) chunks.push(Buffer.from(buf.subarray(0, n)))
    return Buffer.concat(chunks).toString('utf8')
  } finally {
    closeSync(fd)
  }
}

describe('dead-code-1 removed surface', () => {
  it('drops files no real entry point reaches', () => {
    const stillThere = removedFiles.filter((rel) => existsSync(join(root, rel)))
    expect(stillThere).toEqual([])
  })

  it('drops exports whose names never appear outside the declaration', () => {
    const stillExported: string[] = []
    for (const [rel, name] of removedExports) {
      const text = readText(rel)
      const exported = new RegExp(
        `export\\s+(?:async\\s+)?(?:function|const|class|type|interface)\\s+${name}\\b`
      )
      if (exported.test(text)) stillExported.push(`${rel}#${name}`)
    }
    expect(stillExported).toEqual([])
  })

  it('keeps the live neighbours of each removed export', () => {
    const intents = readText('src/main/application-intents.ts')
    expect(intents).toMatch(/export function parseApplicationIntent/)
    const skills = readText('src/main/mode-skills.ts')
    expect(skills).toMatch(/export function setModeSkillsRootForTests/)
    expect(skills).toMatch(/return modeSkillLock\(\)/)
    const charts = readText('operator/src/charts.ts')
    expect(charts).toMatch(/export function bars/)
    expect(charts).toMatch(/export function choropleth/)
  })
})
