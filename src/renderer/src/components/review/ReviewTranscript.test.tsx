import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import type { TranscriptLine } from '@shared/ipc'
import { speechRouteAfterSwitch } from '@shared/speech-route'
import { liveSpeechRoute } from '../../lib/speech-route-live'
import { ReviewTranscript, TranscriptDisclosure } from './ReviewTranscript'
import { clockMinutes } from './review-format'

const STARTED = 1_700_000_000_000
const lines: TranscriptLine[] = [
  { speaker: 'you', text: 'First on the cloud.', t: STARTED + 10_000 },
  { speaker: 'them', text: 'Second on the cloud.', t: STARTED + 50_000 },
  { speaker: 'you', text: 'Third on this computer.', t: STARTED + 70_000 }
]
const noop = (): void => {}
const props = { speechLines: lines, open: true, onOpenChange: noop, copied: false, copyError: null, onCopy: noop }
const DIVIDER = /Continued with on-device speech at /

afterEach(() => liveSpeechRoute.clear())

describe('the Review divider for a meeting that continued on-device', () => {
  it('sits between the last cloud line and the first on-device line, as a separator and not a transcript line', () => {
    const html = renderToStaticMarkup(<TranscriptDisclosure {...props} divider={{ index: 2, at: STARTED + 60_000 }} />)
    expect(html.match(DIVIDER)).toHaveLength(1)
    expect(html).toContain(`Continued with on-device speech at ${clockMinutes(STARTED + 60_000)}`)
    expect(html).toContain('role="separator"')
    expect(html.indexOf('Second on the cloud.')).toBeLessThan(html.search(DIVIDER))
    expect(html.search(DIVIDER)).toBeLessThan(html.indexOf('Third on this computer.'))
    // It is drawn from metadata: the line count and the line markers are unchanged.
    expect(html).toContain('Full transcript · 3 lines')
    expect(html.match(/data-t=/g)).toHaveLength(3)
  })

  it('sits after the last line when nothing was said after the switch', () => {
    const html = renderToStaticMarkup(<TranscriptDisclosure {...props} divider={{ index: 3, at: STARTED + 90_000 }} />)
    expect(html.indexOf('Third on this computer.')).toBeLessThan(html.search(DIVIDER))
  })

  it('shows nothing for a meeting that never switched', () => {
    expect(renderToStaticMarkup(<TranscriptDisclosure {...props} divider={null} />)).not.toMatch(DIVIDER)
    expect(renderToStaticMarkup(<TranscriptDisclosure {...props} />)).not.toMatch(DIVIDER)
  })

  it('shows the divider of the live meeting before it has a saved file, and never another meeting’s', () => {
    liveSpeechRoute.set({ startedAt: STARTED, route: speechRouteAfterSwitch(60_000) })
    const live = renderToStaticMarkup(<ReviewTranscript {...props} savedFile={null} />)
    expect(live).toContain(`Continued with on-device speech at ${clockMinutes(STARTED + 60_000)}`)
    expect(live.indexOf('Second on the cloud.')).toBeLessThan(live.search(DIVIDER))
    expect(live.search(DIVIDER)).toBeLessThan(live.indexOf('Third on this computer.'))

    // A saved meeting reads its own record, never the live route.
    expect(renderToStaticMarkup(<ReviewTranscript {...props} savedFile="2026-10-26-sync.md" />)).not.toMatch(DIVIDER)

    liveSpeechRoute.clear()
    expect(renderToStaticMarkup(<ReviewTranscript {...props} savedFile={null} />)).not.toMatch(DIVIDER)
  })

  it('shows no divider for a live meeting that started on-device and never used cloud speech', () => {
    liveSpeechRoute.set({ startedAt: STARTED, route: speechRouteAfterSwitch(0) })
    expect(renderToStaticMarkup(<ReviewTranscript {...props} savedFile={null} />)).not.toMatch(DIVIDER)
  })
})

describe('speaker confirmation badge', () => {
  const row = (nameState: 'suggestion' | 'confirmed'): string =>
    renderToStaticMarkup(
      <TranscriptDisclosure
        {...props}
        speechLines={[{ speaker: 'them', text: 'Synthetic roadmap line.', t: STARTED, name: 'Tony', nameState }]}
      />
    )

  it('shows a confirmation badge only after two clues have confirmed the name', () => {
    const confirmed = row('confirmed')
    expect(confirmed).toContain('Tony')
    expect(confirmed).toContain('Confirmed')
    expect(confirmed).toContain('data-speaker-badge="confirmed"')
    const suggestion = row('suggestion')
    expect(suggestion).toContain('Tony')
    expect(suggestion).not.toContain('data-speaker-badge="confirmed"')
    expect(suggestion).not.toContain('>Confirmed<')
  })
})

describe('transcript display: spoken numbers and times are formatted for the line language only', () => {
  it('shows 10h30 for a Portuguese line while the stored text stays as decoded', () => {
    const saved: TranscriptLine[] = [
      { speaker: 'them', text: 'A reunião é às dez e meia.', t: STARTED, lang: 'Portuguese' }
    ]
    const html = renderToStaticMarkup(<TranscriptDisclosure {...props} speechLines={saved} divider={null} />)
    expect(html).toContain('A reunião é às 10h30.')
    expect(saved[0].text).toBe('A reunião é às dez e meia.')
  })
})

describe('name buttons on the transcript of a meeting that has no saved file on screen', () => {
  it('are offered only on a line that carries a voice label or a name, never on your own', () => {
    const rows: TranscriptLine[] = [
      { speaker: 'them', name: 'Nia Quill', text: 'First.', t: STARTED },
      { speaker: 'them', text: 'No voice known.', t: STARTED + 1_000 },
      { speaker: 'you', text: 'Mine.', t: STARTED + 2_000 },
      { speaker: 'them', name: 'Speaker 2', text: 'Another voice.', t: STARTED + 3_000 }
    ]
    const html = renderToStaticMarkup(<ReviewTranscript {...props} speechLines={rows} savedFile={null} />)
    expect(html.split('aria-label="Name this voice Nia Quill"').length - 1).toBe(1)
  })
})
