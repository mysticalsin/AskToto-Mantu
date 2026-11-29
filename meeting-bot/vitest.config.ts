import { defineConfig } from 'vitest/config'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { timingReporterConfig } from '../scripts/ci/timing-reporters.mjs'

// Hermetic HOME/TMP, same shape as cloudflare-proxy/vitest.config.ts. This package never reads the
// user's home, brain index or OneDrive; the sandbox keeps it that way if a future test starts to.
const testHome = mkdtempSync(join(tmpdir(), 'metis-test-home-meeting-bot-'))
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

/**
 * Own config: the root vitest include globs never reach meeting-bot/ (it is a server-side worker
 * package, not part of the Electron app). Chained from package.json `test` via `test:meeting-bot`.
 */
export default defineConfig({
  test: {
    root: dirname(fileURLToPath(import.meta.url)),
    environment: 'node',
    env: hermeticHomeEnv,
    testTimeout: 60_000,
    include: ['src/**/*.test.ts'],
    ...timingReporterConfig('meeting-bot')
  }
})
