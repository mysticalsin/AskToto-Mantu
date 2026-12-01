import { describe, expect, it } from 'vitest'
import {
  describeOcrEngine,
  ocrAddonFileName,
  ocrEngineLabel,
  ocrRustTargetSupported,
  selectOcrEngine,
  type OcrAddonProbe
} from './ocr-engine'

const built = (over: Partial<OcrAddonProbe> = {}): OcrAddonProbe => ({
  bytes: 700_000,
  symlink: false,
  built: true,
  ...over
})

describe('OCR engine selection per platform', () => {
  it.each([
    ['darwin', 'arm64'],
    ['darwin', 'x64'],
    ['win32', 'x64']
  ])('uses the Rust addon on %s-%s when that binary was built', (platform, arch) => {
    const selected = selectOcrEngine(platform, arch, built())
    expect(selected).toEqual({
      target: `${platform}-${arch}`,
      addon: `ocr-core.${platform}-${arch}.node`,
      engine: 'rust',
      reason: 'prebuilt'
    })
    expect(ocrRustTargetSupported(platform, arch)).toBe(true)
    expect(ocrAddonFileName(platform, arch)).toBe(`ocr-core.${platform}-${arch}.node`)
  })

  it.each([
    ['darwin', 'x64'],
    ['win32', 'x64'],
    ['darwin', 'arm64']
  ])('keeps the system engine when the %s-%s addon is missing', (platform, arch) => {
    expect(selectOcrEngine(platform, arch, built({ bytes: null, built: false }))).toMatchObject({
      engine: 'system',
      reason: 'load'
    })
  })

  it.each([
    ['linux', 'x64'],
    ['linux', 'arm64'],
    ['win32', 'arm64'],
    ['win32', 'ia32'],
    ['darwin', 'arm'],
    ['darwin', 'ia32'],
    ['', ''],
    ['darwin', ''],
    ['win32', 'x64 ']
  ])('never selects Rust for %s-%s, even if a file is present', (platform, arch) => {
    const selected = selectOcrEngine(platform, arch, built())
    expect(selected.engine).toBe('system')
    expect(selected.reason).toBe('unsupported')
    expect(ocrRustTargetSupported(platform, arch)).toBe(false)
  })

  it('rejects an empty, non-finite, symlink, or unbuilt file', () => {
    expect(selectOcrEngine('darwin', 'x64', built({ bytes: 0, built: false })).reason).toBe('empty')
    expect(selectOcrEngine('win32', 'x64', built({ bytes: Number.NaN, built: false })).reason).toBe('empty')
    expect(selectOcrEngine('darwin', 'arm64', built({ bytes: -1, built: false })).reason).toBe('empty')
    expect(selectOcrEngine('darwin', 'x64', built({ symlink: true })).reason).toBe('invalid')
    expect(selectOcrEngine('win32', 'x64', built({ built: false })).reason).toBe('invalid')
    expect(selectOcrEngine('darwin', 'x64', built({ bytes: 1, built: false })).engine).toBe('system')
  })

  it('does not treat a missing file as empty when the probe says it is absent', () => {
    expect(selectOcrEngine('win32', 'x64', { bytes: null, symlink: false, built: false }).reason).toBe('load')
  })
})

describe('OCR engine diagnostics', () => {
  it('names the system fallback and the target after a missed addon', () => {
    const report = describeOcrEngine({
      platform: 'darwin',
      arch: 'x64',
      active: 'system',
      reason: 'load'
    })
    expect(report).toEqual({
      target: 'darwin-x64',
      addon: 'ocr-core.darwin-x64.node',
      supported: true,
      active: 'system',
      reason: 'load'
    })
    expect(ocrEngineLabel(report)).toBe('On-device OCR (system fallback, darwin-x64)')
    expect(ocrEngineLabel(report)).toContain('system fallback')
  })

  it('names Windows the same way when the read used the system engine', () => {
    const report = describeOcrEngine({
      platform: 'win32',
      arch: 'x64',
      active: 'system',
      reason: 'gate'
    })
    expect(report.reason).toBe('gate')
    expect(ocrEngineLabel(report)).toBe('On-device OCR (system fallback, win32-x64)')
  })

  it('names the Rust target when that addon served the read', () => {
    const report = describeOcrEngine({
      platform: 'darwin',
      arch: 'arm64',
      active: 'rust',
      reason: 'rust'
    })
    expect(report.reason).toBe('prebuilt')
    expect(ocrEngineLabel(report)).toBe('On-device OCR (darwin-arm64)')
  })

  it('stays unloaded until a read on a supported target, and unsupported elsewhere', () => {
    expect(
      describeOcrEngine({ platform: 'darwin', arch: 'x64', active: 'unset', reason: null }).reason
    ).toBe('unloaded')
    expect(ocrEngineLabel(describeOcrEngine({
      platform: 'darwin',
      arch: 'x64',
      active: 'unset',
      reason: null
    }))).toBe('On-device OCR (darwin-x64, not read yet)')
    const other = describeOcrEngine({ platform: 'linux', arch: 'x64', active: null, reason: 'load' })
    expect(other.active).toBe('unset')
    expect(other.reason).toBe('unsupported')
    expect(ocrEngineLabel(other)).toBe('On-device OCR')
  })

  it('drops a reason that is not an engine code, including text from a failed read', () => {
    const report = describeOcrEngine({
      platform: 'win32',
      arch: 'x64',
      active: 'system',
      reason: 'secret screen phrase'
    })
    expect(report.reason).toBe('load')
    expect(JSON.stringify(report)).not.toContain('secret')
    expect(ocrEngineLabel(report)).not.toContain('secret')
  })

  it('keeps empty and invalid as the visible reason for a bad addon', () => {
    expect(
      describeOcrEngine({ platform: 'darwin', arch: 'x64', active: 'system', reason: 'empty' }).reason
    ).toBe('empty')
    expect(
      describeOcrEngine({ platform: 'darwin', arch: 'x64', active: 'system', reason: 'invalid' }).reason
    ).toBe('invalid')
  })

  it.each([
    ['darwin', 'x64'],
    ['win32', 'x64'],
    ['darwin', 'arm64']
  ])('keeps fallback when the system engine served a %s-%s read', (platform, arch) => {
    const report = describeOcrEngine({
      platform,
      arch,
      active: 'system',
      reason: 'fallback'
    })
    expect(report.reason).toBe('fallback')
    expect(report.active).toBe('system')
    expect(ocrEngineLabel(report)).toBe(`On-device OCR (system fallback, ${platform}-${arch})`)
    expect(JSON.stringify(report)).not.toContain('http')
  })

  it('drops an empty reason, a wrong-case engine, and a timeout string', () => {
    expect(
      describeOcrEngine({ platform: 'win32', arch: 'x64', active: 'system', reason: '' }).reason
    ).toBe('load')
    expect(
      describeOcrEngine({ platform: 'darwin', arch: 'arm64', active: 'RUST', reason: 'prebuilt' }).active
    ).toBe('unset')
    const timed = describeOcrEngine({
      platform: 'darwin',
      arch: 'x64',
      active: 'system',
      reason: 'timed out after 15000ms'
    })
    expect(timed.reason).toBe('load')
    expect(JSON.stringify(timed)).not.toContain('15000')
  })
})
