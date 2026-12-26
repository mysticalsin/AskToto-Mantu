// Put the test-only shim into the built main entries, before a second, throwaway package is made from them.
//   node scripts/qa/weak-pc/inject.mjs out/main
import { copyFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isHostedRunner } from '../lib/windows-host.mjs'

const REQUIRE = 'require("./qa-weak-pc-shim.cjs");'
const STRICT = '"use strict";'

/** Returns the entries changed. Refuses outside a hosted runner, so no developer build can carry the shim. */
export function injectShim(outMain, env = process.env) {
  if (!isHostedRunner(env)) throw new Error('the weak-PC shim is only ever injected on a hosted CI runner')
  for (const name of ['shim', 'profile']) {
    copyFileSync(fileURLToPath(new URL(`./${name}.cjs`, import.meta.url)), join(outMain, `qa-weak-pc-${name}.cjs`))
  }
  const changed = []
  for (const name of readdirSync(outMain)
    .filter((file) => file.endsWith('.js'))
    .sort()) {
    const file = join(outMain, name)
    const text = readFileSync(file, 'utf8')
    if (text.includes(REQUIRE)) continue
    const at = text.startsWith(STRICT) ? STRICT.length : 0
    writeFileSync(file, text.slice(0, at) + REQUIRE + text.slice(at))
    changed.push(name)
  }
  return changed
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const changed = injectShim(resolve(process.argv[2] ?? 'out/main'))
  if (!changed.includes('index.js')) throw new Error('the main entry was not found')
  console.log(`[weak-pc] shim added to ${changed.join(', ')}`)
}
