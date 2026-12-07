import { defineConfig } from 'vitest/config'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// Own root, same hermetic home shape as meeting-bot/vitest.config.ts. This package never reads the
// user's home, brain index or OneDrive. `@shared` lets the contract test import Métis validators.
const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../..')
const testHome = mkdtempSync(join(tmpdir(), 'metis-test-home-spotlight-ref-'))
const testTmpDir = join(testHome, 'tmp')
const cacheDir = join(testTmpDir, 'vite-cache')
mkdirSync(cacheDir, { recursive: true })
const hermeticHomeEnv = {
  HOME: testHome,
  USERPROFILE: testHome,
  OneDrive: '',
  OneDriveCommercial: '',
  OneDriveConsumer: '',
  APPDATA: join(testHome, 'AppData', 'Roaming'),
  LOCALAPPDATA: join(testHome, 'AppData', 'Local'),
  TMPDIR: testTmpDir,
  TMP: testTmpDir,
  TEMP: testTmpDir
}

export default defineConfig({
  cacheDir,
  define: {
    __METIS_QA_IDENTITY__: 'false'
  },
  resolve: {
    alias: [{ find: '@shared', replacement: resolve(repoRoot, 'src/shared') }]
  },
  server: {
    fs: {
      allow: [repoRoot]
    }
  },
  test: {
    root: here,
    environment: 'node',
    env: hermeticHomeEnv,
    testTimeout: 60_000,
    hookTimeout: 120_000,
    fileParallelism: false,
    include: ['test/**/*.test.ts']
  }
})
