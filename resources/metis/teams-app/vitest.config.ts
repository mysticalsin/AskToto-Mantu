import { defineConfig } from 'vitest/config'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Hermetic HOME/TMP, same shape as meeting-bot/vitest.config.ts. This package never reads the
// user's home, brain index or OneDrive; the sandbox keeps it that way if a future test starts to.
const testHome = mkdtempSync(join(tmpdir(), 'metis-test-home-teams-app-'))
const testTmpDir = join(testHome, 'tmp')
mkdirSync(testTmpDir, { recursive: true })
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

const packageDir = dirname(fileURLToPath(import.meta.url))

/**
 * Own config: the root vitest include globs never reach teams-app/. Chained from package.json
 * `test` by brief 4 (this package must not edit package.json). The line to add is:
 * "test:teams-app": "vitest run --config teams-app/vitest.config.ts"
 *
 * `root` is the repo so `--root .` from resources/metis and the chained script see the same files.
 */
export default defineConfig({
  test: {
    root: join(packageDir, '..'),
    environment: 'node',
    env: hermeticHomeEnv,
    testTimeout: 60_000,
    include: ['teams-app/**/*.test.ts']
  }
})
