/**
 * Sweep A red tests (UX polish, motion, WCAG 2.2 AA).
 * Each case describes the release contract and fails on preview-v5.
 * Do not skip, xfail, or weaken these assertions.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '../../..')
const src = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8')

function sliceFrom(text: string, start: string, length: number): string {
  const at = text.indexOf(start)
  expect(at, start).toBeGreaterThan(-1)
  return text.slice(at, at + length)
}

describe('sweep A UX and WCAG 2.2 AA contracts', () => {
  it('moves focus into the coach when the rail is opened from the keyboard', () => {
    const effect = sliceFrom(src('src/renderer/src/components/RightEdgeSidecar.tsx'), 'useLayoutEffect', 600)
    expect(effect).toMatch(/coachRef\.current\?\.focus\(/)
  })

  it('keeps the recording-consent line inside the coach drawer instead of over the Next card', () => {
    const sidecar = src('src/renderer/src/components/RightEdgeSidecar.tsx')
    const stay = sidecar.indexOf('className="coach-consent-stay"')
    const drawerEnd = sidecar.lastIndexOf('</aside>')
    expect(stay).toBeGreaterThan(-1)
    expect(drawerEnd).toBeGreaterThan(-1)
    expect(stay).toBeLessThan(drawerEnd)
  })
})

describe('sweep A speech and consent contracts', () => {
  it('focuses Cancel when the pre-capture consent banner opens', () => {
    const reminder = src('src/renderer/src/components/RecordingConsentReminder.tsx')
    // Sentinel L-1 supersedes sweep A UX-A03: initial focus is Cancel, not Acknowledge.
    expect(reminder).toMatch(/cancelRef\.current\?\.focus\(/)
    expect(reminder).not.toMatch(/acknowledgeRef\.current\?\.focus\(/)
  })

  it('traps Tab inside the cloud speech dialog and cancels on Escape', () => {
    const dialog = src('src/renderer/src/components/CloudSpeechConsentDialog.tsx')
    expect(dialog).toMatch(/Escape/)
    expect(dialog).toMatch(/Tab/)
  })

  it('does not say “system audio audio” in the cloud speech consent sentence', () => {
    const dialog = src('src/renderer/src/components/CloudSpeechConsentDialog.tsx')
    expect(dialog).not.toMatch(/trackNames\.join\(' and '\)\} audio/)
  })
})

describe('sweep A speech and consent contracts', () => {
  it('focuses Cancel when the pre-capture consent banner opens', () => {
    const reminder = src('src/renderer/src/components/RecordingConsentReminder.tsx')
    // Sentinel L-1 supersedes sweep A UX-A03: initial focus is Cancel, not Acknowledge.
    expect(reminder).toMatch(/cancelRef\.current\?\.focus\(/)
    expect(reminder).not.toMatch(/acknowledgeRef\.current\?\.focus\(/)
  })

  it('traps Tab inside the cloud speech dialog and cancels on Escape', () => {
    const dialog = src('src/renderer/src/components/CloudSpeechConsentDialog.tsx')
    expect(dialog).toMatch(/Escape/)
    expect(dialog).toMatch(/Tab/)
  })

  it('does not say “system audio audio” in the cloud speech consent sentence', () => {
    const dialog = src('src/renderer/src/components/CloudSpeechConsentDialog.tsx')
    expect(dialog).not.toMatch(/trackNames\.join\(' and '\)\} audio/)
  })
})
