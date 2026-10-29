// The metis-mac-helper sidecar is ONE Swift module spread over every top-level .swift file in
// native/mac-helper (main.swift calls into ComputerControl.swift, for example). swiftc has to get all
// of them, and the freshness check has to look at all of them, or the build either fails with
// "cannot find ... in scope" or skips a rebuild after a non-main source changed. Tests/ holds the
// helper's own test harness and fixture generators and is deliberately not part of the binary.
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

/** Absolute paths of every top-level Swift source of the mac helper, sorted for a stable swiftc order. */
export function macHelperSwiftSources(repoRoot) {
  const dir = join(repoRoot, 'native', 'mac-helper')
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.swift'))
    .map((entry) => entry.name)
    .sort()
    .map((name) => join(dir, name))
}
