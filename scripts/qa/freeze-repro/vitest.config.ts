import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

/**
 * The root suite excludes run-matrix.contract.test.ts. This config is what freeze-repro.yml's
 * Ubuntu contract job runs, with the same 30s floor the root suite gives every other test (MQA-007).
 * Ubuntu tolerates a shebang inside an imported .mjs; this job does not run on Windows.
 *
 * The workflow runs vitest from the checkout root, and Vitest resolves include from that root.
 * A bare filename then matches nothing (the contract job exited with "No test files found").
 * dir scans this folder; the repo-relative pattern covers a root that stays the checkout.
 */
const here = fileURLToPath(new URL('.', import.meta.url))

export default defineConfig({
  test: {
    environment: 'node',
    dir: here,
    include: [
      'run-matrix.contract.test.ts',
      'scripts/qa/freeze-repro/run-matrix.contract.test.ts'
    ],
    testTimeout: 30_000,
    hookTimeout: 30_000
  }
})
