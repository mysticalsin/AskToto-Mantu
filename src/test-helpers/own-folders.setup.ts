// Runs before every test file (vitest.config.ts, setupFiles). Test files run beside one another, so each gets folders of
// its own for what the Electron stand-in answers (__mocks__/electron.ts). With one folder for all, a file read the
// settings another one had just saved, or could not remove a folder that another one was still writing to.
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'

process.env.ASKTOTO_TEST_SANDBOX_ROOT = mkdtempSync(join(process.env.METIS_TEST_HOME!, 'file-'))
