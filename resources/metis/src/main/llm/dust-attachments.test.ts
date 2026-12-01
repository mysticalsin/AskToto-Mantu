import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../test-helpers/module-source'

describe('Dust screen asks', () => {
  it('never uploads raw renderer req.image directly and only attaches main-gated Step-2 visionImage fragments', () => {
    const dust = readModuleSource(__dirname, './dust').text
    expect(dust).not.toContain('image_url')
    expect(dust).not.toContain("type: 'image'")
    expect(dust).not.toContain('req.image')
    expect(dust).toContain('opts.req.visionImage')
    expect(dust).toContain('uploadFile')
  })
})
