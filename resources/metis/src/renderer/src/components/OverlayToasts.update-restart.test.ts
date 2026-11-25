import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'

describe('the update toast Restart reports its outcome', () => {
  const overlay = readModuleSource(__dirname, './OverlayToasts').text
  const app = readModuleSource(__dirname, '../App').text

  it('OverlayToasts owns the install call and shows the one-sentence outcome', () => {
    expect(overlay).toMatch(/\.installUpdate\(\)/)
    expect(overlay).toMatch(/updateInstallOutcomeMessage\(/)
    expect(overlay).toMatch(/role="status"[\s\S]*\{restartNotice\}|\{restartNotice\}[\s\S]*role="status"/)
  })

  it('App no longer fires and forgets the install', () => {
    expect(app).not.toMatch(/void window\.toto\.installUpdate\(\)/)
    expect(app).not.toContain('onRestartForUpdate')
  })
})
