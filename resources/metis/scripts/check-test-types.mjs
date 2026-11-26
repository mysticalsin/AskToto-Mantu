#!/usr/bin/env node
/**
 * Typecheck the TEST files, and ratchet the count down (MQA-248).
 *
 * WHY THIS EXISTS
 *
 * `npm run typecheck` runs tsconfig.node.json and tsconfig.web.json, and BOTH set
 * `"exclude": ["**\/*.test.ts", "**\/*.spec.ts"]`. So no test file has ever been typechecked. That is not
 * a cosmetic gap — it is how `-c undefined` reached a tagged release:
 *
 *   local-runtime.test.ts called `start({ gguf, mmproj })` after ModelPaths gained ctxSize/parallel/
 *   gpuLayers. TypeScript would have caught it instantly. Instead it was invisible twice over: excluded
 *   from typecheck, and gated behind `ready ? it : it.skip` requiring a mac binary, so it skipped silently
 *   on every Windows run. "3257 tests, 0 failures" was true and told nobody anything.
 *
 * The identical omission was still sitting in local-runtime.concurrency.test.ts, 20 times, when this gate
 * was written — a mocked spawn meant no runtime ever read the bad value, so only a typecheck could see it.
 *
 * WHY THE RATCHET REMAINS AT ZERO
 *
 * The historical mock-typing debt has been paid down. The accepted count is now zero; it must never
 * increase. A compiler launch failure, interruption or inconsistent result is not evidence of zero
 * diagnostics, so execution outcome is checked independently of the parsed diagnostic count.
 *
 * The stale-baseline check remains covered with a positive synthetic fixture. This keeps the original
 * ratchet contract explicit without restoring headroom to the real repository.
 *
 * Run: `npm run typecheck:tests`.
 */
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * The number of errors accepted today. Only ever revise this DOWNWARD.
 * 2026-08-24: 159 → 139 → 129 → 36 → 30.
 * 2026-09-06: 30 → 29 (updater.test.ts delete-on-required Process fields).
 * 2026-09-06: 29 → 26 after merging origin/release/1.8.3 KineticGrid onto this tip.
 * 2026-09-27: 26 → 24 → 20 after test type debt was paid down in W0 ticket work.
 * 2026-09-27: 20 → 16 after the M2-0009 branch removed four more stale test-type errors.
 * 2026-09-28: 16 → 14 after the M2-0008 merge resolution revealed two more errors already gone.
 *
 * The last pass typed the mocks to the signatures production actually calls, rather than letting them be
 * inferred from a stub body — which is what had made `mock.calls[0][0]` a type error against a call the
 * app makes on every request. It surfaced two more real defects on the way: a test asserting against a
 * providerId that does not exist ('claude-api'), and FIVE more `{ gguf, mmproj }` omissions — the same
 * `-c undefined` shape, in a third file.
 * 2026-09-27: 24 → 19 after the M2-0036 test surface stopped contributing additional diagnostics.
 * 2026-09-28: 19 → 10 after CI proved the lower test-type count on the M2-0036 branch.
 * 2026-09-28: 10 → 9 after CI proved one more stale test-type error was gone on M2-0092.
 * 2026-09-28: 16 → 12 after the current integration merge removed four more stale test-type errors.
 * 2026-09-28: 12 → 7 after this merge resolution revealed five more errors already gone.
 * 2026-09-30: 7 → 5 after CI proved one stale error was gone and M2-0510 typed the managed Dust mock.
 * 2026-10-08: 5 → 0 by retaining production callback and PathLike signatures in the remaining test mocks.
 */
const BASELINE = 0

let output = ''
let compilerSucceeded = false
let diagnosticExit = false
try {
  output = execFileSync(
    process.execPath,
    [
      // The tests project is large; give the compiler an explicit heap so a hosted runner's default cannot kill it.
      '--max-old-space-size=6144',
      join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc'),
      '--noEmit',
      '-p',
      join(repoRoot, 'tsconfig.tests.json')
    ],
    { encoding: 'utf8', stdio: 'pipe', cwd: repoRoot, maxBuffer: 64 * 1024 * 1024 }
  )
  compilerSucceeded = true
} catch (e) {
  output = `${e.stdout ?? ''}${e.stderr ?? ''}`
  diagnosticExit = (e.status === 1 || e.status === 2) && e.signal == null && e.code == null
  if (!diagnosticExit)
    console.error(`[check:test-types] compiler ended: status=${e.status} signal=${e.signal} code=${e.code}`)
}

const lines = output.split(/\r?\n/).filter((l) => / error TS\d+: /.test(l))
const count = lines.length

if (compilerSucceeded ? count !== 0 : !diagnosticExit || count === 0) {
  console.error('[check:test-types] FAIL — compiler execution did not produce a valid typecheck result.')
  process.exit(1)
}

if (count > BASELINE) {
  const byFile = new Map()
  for (const line of lines) {
    const file = line.split('(')[0]
    byFile.set(file, (byFile.get(file) ?? 0) + 1)
  }
  console.error(`[check:test-types] FAIL — ${count} type errors in test files, up from the ${BASELINE} baseline.`)
  console.error('')
  console.error('  Compiler diagnostics:')
  for (const line of lines) console.error(`    ${line}`)
  console.error('')
  console.error('  Test files are excluded from `npm run typecheck`, so an error here is one nothing else')
  console.error('  can see. This is the class that shipped `-c undefined` into a tagged release: a test')
  console.error('  calling production code with a shape that no longer exists.')
  console.error('')
  console.error('  Worst files:')
  for (const [file, n] of [...byFile.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5)) {
    console.error(`    ${String(n).padStart(4)}  ${file}`)
  }
  console.error('')
  console.error('  Fix the new errors. Do NOT raise the baseline.')
  process.exit(1)
}

if (count < BASELINE) {
  console.error(`[check:test-types] FAIL — ${count} type errors, BELOW the ${BASELINE} baseline. Good news, but the`)
  console.error(`  baseline is now stale and would let ${BASELINE - count} new errors back in unnoticed.`)
  console.error(`  Set BASELINE = ${count} in scripts/check-test-types.mjs and commit it with your fix.`)
  process.exit(1)
}

console.log(`[check:test-types] OK — ${count} known type errors in test files, at the baseline (never rising).`)
