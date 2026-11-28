import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../test-helpers/module-source'

describe('Dust screen asks', () => {
  it('sends text only and never uploads a screenshot', () => {
    const dust = readModuleSource(__dirname, './dust').text
    expect(dust).not.toContain('files.upload')
    expect(dust).not.toContain('contentFragment')
    expect(dust).not.toContain('image_url')
    expect(dust).not.toContain("type: 'image'")
    expect(dust).not.toContain('req.image')
  })
})
