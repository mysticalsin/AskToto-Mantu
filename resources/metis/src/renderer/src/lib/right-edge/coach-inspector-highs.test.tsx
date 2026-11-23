/**
 * Inspector Highs on the coach surface at bdadd05.
 * The live line belongs inside the open card. A parked drawer must not keep a second copy mounted.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const app = readFileSync(join(__dirname, '../../App.tsx'), 'utf8')

function coachSurface(source: string): string {
  const start = source.indexOf('if (coachSurface)')
  expect(start).toBeGreaterThan(-1)
  return source.slice(start, source.indexOf('const body:', start))
}

describe('parked drawer does not repeat the live line', () => {
  it('unmounts LiveCoachMount while the drawer is parked', () => {
    const block = coachSurface(app)
    const sidecarAt = block.indexOf('<RightEdgeSidecar')
    expect(sidecarAt).toBeGreaterThan(-1)
    // The cue is the card's meeting line, not a second panel beside the parked drawer.
    expect(block).toContain('currentMeeting=')
    expect(block).not.toContain('LiveCoachMount')
  })
})
