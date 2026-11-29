import { app } from 'electron'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromiumProfilePath } from './lifecycle/profile-path'

function unpackaged(): boolean {
  try {
    return app.isPackaged !== true
  } catch {
    return false
  }
}

// Self-test sets ASKTOTO_SELFTEST before process start. Choose its directory here, before electron-log
// loads, so the first log write cannot land in ~/Library/Logs.
if (unpackaged() && process.env.ASKTOTO_SELFTEST && !process.env.ASKTOTO_USERDATA?.trim()) {
  process.env.ASKTOTO_USERDATA = mkdtempSync(join(tmpdir(), 'asktoto-selftest-userdata-'))
}

// Default logs are prefixed in applyResolvedChromiumProfile, after the unpackaged `-dev` suffix.
// Pinning them here would cache the unsuffixed directory for the rest of the process.
const isolatedRoot = process.env.ASKTOTO_USERDATA?.trim()
if (isolatedRoot) {
  try {
    app.setPath('logs', chromiumProfilePath(join(isolatedRoot, 'logs')))
  } catch {
    /* app not ready: logger.ts still points the file transport at this directory */
  }
}
