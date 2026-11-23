/**
 * Inspector Highs on the coach surface at bdadd05.
 * The live line belongs inside the open card. A parked drawer must not keep a second copy mounted.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { RightEdgeSidecar } from '../../components/RightEdgeSidecar'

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

describe('the card does not deny a meeting Know is quoting', () => {
  it('hides the not-started line when Know quotes this meeting', () => {
    const html = renderToStaticMarkup(
      <RightEdgeSidecar
        open
        onOpen={() => undefined}
        onClose={() => undefined}
        currentMeeting="We need the pilot by Friday"
      />
    )
    expect(html).toContain('Know')
    expect(html).toContain('From this meeting: We need the pilot by Friday')
    expect(html).not.toContain('The coach is ready when the meeting starts.')
  })

  it('keeps the not-started line when nothing has been said', () => {
    const html = renderToStaticMarkup(
      <RightEdgeSidecar open onOpen={() => undefined} onClose={() => undefined} />
    )
    expect(html).toContain('The coach is ready when the meeting starts.')
  })
})
