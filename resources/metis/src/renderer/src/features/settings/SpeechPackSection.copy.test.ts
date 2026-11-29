import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { displayedPackState, packStateLabel } from './speech-pack-section-state'

const src = readFileSync(join(__dirname, 'SpeechPackSection.tsx'), 'utf8')

describe('SpeechPackSection on-device speech model copy', () => {
  it('does not keep the optional-download intro', () => {
    expect(src).not.toContain('Download is optional')
  })

  it('keeps the heading the browser test waits for', () => {
    expect(src).toContain('On-device speech model')
  })

  it('keeps the could-not-finish error label', () => {
    expect(packStateLabel('error')).toBe('Could not finish')
  })

  it('says Ready when the engine can already run', () => {
    expect(displayedPackState('not-installed', 'ready')).toBe('Ready')
    expect(displayedPackState('not-installed', 'model-needed')).toBe('Model needed')
  })

  it('cuts only the intro under the heading and leaves the status block in place', () => {
    expect(src).not.toContain('starts only when you choose it')
    expect(src).not.toContain('device before using it')
    const headingClose = src.indexOf('>On-device speech model</h3>')
    expect(headingClose).toBeGreaterThanOrEqual(0)
    const afterHeading = src.slice(headingClose)
    expect(afterHeading).toMatch(/<\/h3>\s*\{!currentSnapshot \?/)
    expect(afterHeading).toContain('Loading model status')
    expect(src).toContain("currentSnapshot.selectedEngine === 'whisper' ? 'Whisper base' : 'Parakeet'")
  })
})
