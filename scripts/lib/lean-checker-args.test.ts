import { describe, expect, it } from 'vitest'
import { parseLeanCheckerArgs, shouldVerifyStagedPayloadBytes } from './lean-checker-args.mjs'

describe('unsigned lean package checker arguments', () => {
  it('requires a single concrete target architecture', () => {
    expect(parseLeanCheckerArgs(['mac', '/tmp/resources', '--arch=arm64'])).toEqual({
      target: 'mac',
      resourcesArg: '/tmp/resources',
      arch: 'arm64',
      executableName: 'Metis.exe',
      platform: 'darwin'
    })
    expect(() => parseLeanCheckerArgs(['mac', '/tmp/resources', '--arch=arm64', '--arch=x64'])).toThrow(/duplicate/)
  })

  it('accepts --post-sign on signed Windows lean builds and still rejects it on macOS', () => {
    expect(parseLeanCheckerArgs(['win', '/tmp/resources', '--arch=x64', '--post-sign'])).toEqual({
      target: 'win',
      resourcesArg: '/tmp/resources',
      arch: 'x64',
      executableName: 'Metis.exe',
      platform: 'win32',
      postSign: true
    })
    expect(() => parseLeanCheckerArgs(['win', '/tmp/resources', '--arch=x64', '--post-sign', '--post-sign'])).toThrow(
      /Unknown or duplicate option/
    )
    expect(() => parseLeanCheckerArgs(['mac', '/tmp/resources', '--arch=arm64', '--post-sign'])).toThrow(
      /Unknown or duplicate option/
    )
    expect(() => parseLeanCheckerArgs(['win', '/tmp/resources', '--arch=x64', '--skip-assets'])).toThrow(
      /Unknown or duplicate option/
    )
  })

  it('skips raw staged byte comparison only for signed Windows .exe payloads and keeps .node byte-verified', () => {
    expect(shouldVerifyStagedPayloadBytes('managed-node/win-x64/node.exe', { platform: 'win32', postSign: true })).toBe(
      false
    )
    expect(shouldVerifyStagedPayloadBytes('vcredist/vc_redist.x64.exe', { platform: 'win32', postSign: true })).toBe(
      false
    )
    expect(
      shouldVerifyStagedPayloadBytes('ocr-core/ocr-core.win32-x64.node', { platform: 'win32', postSign: true })
    ).toBe(true)
    expect(shouldVerifyStagedPayloadBytes('managed-node/win-x64/node.exe', { platform: 'win32', postSign: false })).toBe(
      true
    )
    expect(shouldVerifyStagedPayloadBytes('managed-node/darwin-arm64/bin/node', { platform: 'darwin', postSign: false })).toBe(
      true
    )
  })

  it('rejects universal and unsupported platform architecture combinations', () => {
    expect(() => parseLeanCheckerArgs(['mac', '/tmp/resources', '--arch=universal'])).toThrow(/Usage/)
    expect(() => parseLeanCheckerArgs(['win', '/tmp/resources', '--arch=arm64'])).toThrow(/x64 only/)
  })
})
