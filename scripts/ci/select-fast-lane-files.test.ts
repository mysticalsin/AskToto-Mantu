import { describe, expect, it } from 'vitest'
import { selectFastLaneFiles } from './select-fast-lane-files.mjs'

describe('selectFastLaneFiles', () => {
  it('drops root config, lockfile, workflow, native and markdown paths', () => {
    const dropped = [
      'package.json',
      'package-lock.json',
      'vitest.config.ts',
      'tsconfig.json',
      'tsconfig.node.json',
      'tsconfig.web.json',
      'tsconfig.tests.json',
      'electron.vite.config.ts',
      '.github/workflows/build.yml',
      'native-app/project.yml',
      'native/mac-helper/Package.swift',
      'docs/README.md',
      'README.md',
      'operator/package.json',
      'cloudflare-proxy/package-lock.json'
    ]
    expect(selectFastLaneFiles(dropped)).toEqual([])
  })

  it('keeps code, test and non-manifest json files in workspace source roots', () => {
    const kept = [
      'src/main/index.ts',
      'src/renderer/src/features/settings/OperatorUrlField.tsx',
      'src/renderer/src/features/settings/release-version.contract.test.ts',
      'scripts/ci/select-fast-lane-files.mjs',
      'scripts/architecture-baseline.json',
      'intelligence/src/lib/winloss.test.ts',
      'operator/src/index.ts',
      'cloudflare-proxy/src/index.ts',
      'meeting-bot/src/index.ts'
    ]
    expect(selectFastLaneFiles(kept)).toEqual(kept)
  })

  it('returns only code and test files on a mixed metadata and code PR', () => {
    const mixed = [
      'package.json',
      'package-lock.json',
      'native-app/project.yml',
      'src/main/index.ts',
      'src/renderer/src/features/settings/OperatorUrlField.tsx',
      'src/renderer/src/features/settings/release-version.contract.test.ts'
    ]
    expect(selectFastLaneFiles(mixed)).toEqual([
      'src/main/index.ts',
      'src/renderer/src/features/settings/OperatorUrlField.tsx',
      'src/renderer/src/features/settings/release-version.contract.test.ts'
    ])
  })

  it('returns an empty list on a metadata-only PR', () => {
    expect(selectFastLaneFiles(['package.json', 'package-lock.json', 'native-app/project.yml'])).toEqual([])
  })
})
