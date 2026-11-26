#!/usr/bin/env node
/**
 * Fail unless every Electron fuse the policy names is set correctly in the PACKAGED app (SEC-T H3).
 * Run it after electron-builder (which flips the fuses just before signing), against the directory that
 * holds the .app (macOS) or the unpacked app (Windows):
 *   node scripts/check-electron-fuses.mjs release/mac-universal
 *   node scripts/check-electron-fuses.mjs release/win-unpacked
 * The policy and the wire reader live in scripts/lib/electron-fuses.mjs.
 */
import { checkPackagedFuses } from './lib/electron-fuses.mjs'

const target = process.argv[2]
if (!target) {
  console.error('usage: node scripts/check-electron-fuses.mjs <directory-holding-the-packaged-app>')
  process.exit(2)
}
try {
  const { binaries, problems } = checkPackagedFuses(target)
  if (problems.length > 0) {
    console.error(`[check:fuses] FAIL — ${target}:`)
    for (const problem of problems) console.error(`  - ${problem}`)
    process.exit(1)
  }
  console.log(
    `[check:fuses] OK — ${binaries} Electron binar${binaries === 1 ? 'y' : 'ies'} under ${target} match the fuse policy.`
  )
} catch (error) {
  console.error(`[check:fuses] FAIL — ${error.message}`)
  process.exit(1)
}
