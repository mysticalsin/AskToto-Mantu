import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'

describe('on-device OCR is the only screen reader', () => {
  it('the background reader never posts a frame to a model', () => {
    const src = readModuleSource(__dirname, '../../screen-preprocess').text
    expect(src).not.toContain('image_url')
    expect(src).not.toContain('describeOnce')
    expect(src).not.toContain('chat/completions')
  })

  it('a vision ask is grounded from on-device text and the frame is released', () => {
    const host = readModuleSource(__dirname, './host').text
    expect(host).toContain('groundScreenAsk')
    expect(host).not.toContain('nativeImage')
    expect(host).not.toContain('findPictureRegions')
    expect(host).toContain('ocrFrames')
    expect(host).not.toContain('captureFollowUp.record')
    expect(host).toContain('screenTextMemory.remember')
    expect(host).toContain('ocrCopies.forget')
    expect(host).toContain("export { screenTerms } from './screen-terms'")
    const follow = host.slice(host.indexOf('followUp:'), host.indexOf('\n  forget:'))
    expect(follow).toContain('ocrCopies.peek')
    expect(follow).toContain('screenTextMemory.apply')
  })

  it('a typed ask that attaches no screen text is not reported as a screen miss', () => {
    const host = readModuleSource(__dirname, './host').text
    const follow = host.slice(host.indexOf('followUp:'), host.indexOf('\n  forget:'))
    const returns = follow.match(/return .+/g) ?? []
    expect(returns.length).toBeGreaterThan(0)
    expect(returns.every((line) => line.includes('followUpVerdict'))).toBe(true)
    expect(follow).not.toContain('return false')
    expect(follow).toContain('askedForScreen')
  })

  it('sends at most a 1280 px copy and the helper takes a fast 960 pass first', () => {
    const host = readModuleSource(__dirname, './host').text
    const frameHost = readModuleSource(__dirname, '../../ocr-frame-host').text
    const parent = readModuleSource(__dirname, '../../infra/process/ocr-frame-parent').text
    expect(host).toContain('export const OCR_MAX_EDGE = 1280')
    expect(frameHost).toContain('const OCR_MAX_EDGE = 1280')
    expect(parent).not.toContain('ocr-scan-worker')
    expect(parent).not.toContain('scan(')
    const swift = readFileSync(
      join(dirname(readModuleSource(__dirname, './host').path), '../../../../native/mac-helper/OcrEngine.swift'),
      'utf8'
    )
    expect(swift).toContain('recognitionLevel = .fast')
    expect(swift).toContain('usesLanguageCorrection = false')
    expect(swift).toContain('private let firstPassEdge = 960')
    expect(swift).toContain('private let secondPassEdge = 1280')
    expect(swift).not.toContain('.accurate')
  })

  it('the Windows helper stays one long-lived process at below-normal priority', () => {
    const gateway = readModuleSource(__dirname, './win-ocr')
    const script = readFileSync(join(dirname(gateway.path), '../../../../resources/win-ocr/metis-win-ocr.ps1'), 'utf8')
    expect(script).toContain('[System.Diagnostics.ProcessPriorityClass]::BelowNormal')
    expect(gateway.text).not.toMatch(/BelowNormal|setPriority|PriorityClass/)
    expect(gateway.text).not.toContain('new PowerShell')
  })
})
