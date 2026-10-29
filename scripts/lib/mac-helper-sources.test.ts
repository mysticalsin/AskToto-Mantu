import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { macHelperSwiftSources } from './mac-helper-sources.mjs'

const REPO_ROOT = join(__dirname, '..', '..')
const HELPER_DIR = join(REPO_ROOT, 'native', 'mac-helper')

// F-3 (integrate-212): build-mac-helper.mjs compiled only main.swift, while main.swift calls
// runAxControl from ComputerControl.swift, so `npm run dist:qa-identity` failed in predist with
// "cannot find 'runAxControl' in scope". Every top-level Swift source in native/mac-helper is one
// module and must reach swiftc for both slices, and the staleness check must look at all of them.
describe('mac helper Swift sources (build contract)', () => {
  const onDisk = readdirSync(HELPER_DIR)
    .filter((name) => name.endsWith('.swift'))
    .sort()
    .map((name) => join(HELPER_DIR, name))

  it('lists every top-level .swift file in native/mac-helper (and nothing from Tests/)', () => {
    expect(onDisk.length).toBeGreaterThanOrEqual(2)
    const listed = macHelperSwiftSources(REPO_ROOT) as string[]
    expect(listed).toEqual(onDisk)
    expect(listed.some((p) => p.includes(`${join('mac-helper', 'Tests')}`))).toBe(false)
  })

  it('build-mac-helper.mjs passes the whole source list to swiftc and to the freshness check', () => {
    const script = readFileSync(join(REPO_ROOT, 'scripts', 'build-mac-helper.mjs'), 'utf8')
    expect(script).toMatch(/import \{ macHelperSwiftSources \} from '\.\/lib\/mac-helper-sources\.mjs'/)
    // No single hard-coded main.swift source any more.
    expect(script).not.toMatch(/join\(repoRoot, 'native', 'mac-helper', 'main\.swift'\)/)
    // swiftc gets every source, spread after the output path.
    expect(script).toMatch(/'-o',\s*slicePaths\[i\],\s*\.\.\.sources\s*\]/)
    // The mtime test covers every source plus the privacy plist.
    expect(script).toMatch(/\.\.\.sources\.map\(\(s\) => statSync\(s\)\.mtimeMs\)/)
  })
})
