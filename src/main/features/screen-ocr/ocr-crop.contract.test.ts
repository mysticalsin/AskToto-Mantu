import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const helper = join(__dirname, '../../../../native/mac-helper')
const swift = readFileSync(join(helper, 'OcrEngine.swift'), 'utf8')

describe('mac OCR crops the changed band and decodes a thumbnail', () => {
  it('keeps the top row at the top and does not decode a full-size bitmap', () => {
    expect(swift).toContain('let y = Double(row) * cellH')
    expect(swift).not.toContain('yFromTop')
    expect(swift).toContain('shouldReuseReading(cachedOcr.cells, cells)')
    expect(swift).toContain('recognitionLevel = .fast')
    expect(swift).toContain('prewarmOcr()')
    expect(swift).toContain('poll(&pfd, 1, waitMs)')
    expect(swift).not.toContain('readabilityHandler')
    expect(swift).toContain('func decodeCapped')
    expect(swift).toContain('kCGImageSourceThumbnailMaxPixelSize')
    expect(swift).not.toContain('CGImageSourceCreateImageAtIndex')
  })

  it('falls through to the full frame when the crop read finds no lines', () => {
    const start = swift.indexOf('let fresh = try recognizeFast')
    const end = swift.indexOf('return remember(cells, merged, image)')
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const cropBranch = swift.slice(start, end)
    expect(cropBranch).toMatch(/fresh\.isEmpty/)
    expect(cropBranch).toContain('if !fresh.isEmpty')
    // The cache filter and the merge return stay inside the non-empty branch.
    const open = cropBranch.indexOf('if !fresh.isEmpty')
    let depth = 0
    let opened = false
    for (const ch of cropBranch.slice(open)) {
      if (ch === '{') {
        depth += 1
        opened = true
      } else if (ch === '}') depth -= 1
    }
    expect(opened).toBe(true)
    expect(depth).toBe(1)
    const full = swift.indexOf('var lines = try recognizeFast(scaled(image, maxEdge: firstPassEdge))')
    expect(full).toBeGreaterThan(end)
    expect(swift.slice(end, full)).not.toContain('cachedOcr.lines.filter')
  })

  it('a painted top band stays red after the crop and the thumbnail cap', () => {
    if (process.platform !== 'darwin') {
      expect(process.platform).not.toBe('darwin')
      return
    }
    const out = mkdtempSync(join(tmpdir(), 'ocr-crop-'))
    const bin = join(out, 'ocr-crop-check')
    execFileSync(
      'swiftc',
      ['-o', bin, join(helper, 'OcrEngine.swift'), join(helper, 'Tests/ocr-crop-check.swift')],
      { stdio: 'pipe' }
    )
    expect(execFileSync(bin, { encoding: 'utf8' }).trim()).toBe('PASS')
  }, 60_000)
})
