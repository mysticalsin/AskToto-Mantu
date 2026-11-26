// Vitest config for the live probes the Windows acceptance workflow runs (scripts/qa/windows-acceptance/live/*.live.ts).
// They are deliberately NOT *.test.ts: the repository's own suite and its skipped-test audit never see them, and they
// do nothing unless the acceptance runner sets ACC_LIVE_OUT.
import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

const root = resolve(import.meta.dirname, '..', '..', '..')

export default defineConfig({
  root,
  define: { __METIS_QA_IDENTITY__: 'false' },
  resolve: { alias: { '@shared': resolve(root, 'src/shared') } },
  test: {
    globals: true,
    environment: 'node',
    include: ['scripts/qa/windows-acceptance/live/*.live.ts'],
    testTimeout: 120_000,
    hookTimeout: 120_000
  }
})
