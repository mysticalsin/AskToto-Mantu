import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RightEdgeSidecar } from './RightEdgeSidecar'

/** Static markup encodes `&` as `&amp;`. The assertions name the decoded accessible name. */
function decoded(markup: string): string {
  return markup.replaceAll('&amp;', '&')
}

function renderDock(props: {
  listening?: boolean
  paused?: boolean
  startedAt?: number
  liveNotice?: string | null
  onToggleListen?: () => void
  onTogglePause?: () => void
  onHistory?: () => void
  onSpotlightRef?: () => void
  spotlightReady?: boolean
}): string {
  return renderToStaticMarkup(
    <RightEdgeSidecar open onOpen={() => undefined} onClose={() => undefined} {...props} />
  )
}

describe('right-edge meeting labels', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('names a live meeting with the shared end label, pause, and no Stop meeting', () => {
    vi.useFakeTimers()
    vi.setSystemTime(120_000)
    const live = renderDock({
      listening: true,
      paused: false,
      startedAt: 55_000,
      onToggleListen: () => undefined,
      onTogglePause: () => undefined
    })
    const text = decoded(live)

    expect(text).toContain('aria-label="End meeting & get summary"')
    expect(text).toContain('title="End meeting & get summary"')
    expect(text).toContain('aria-label="Pause meeting"')
    expect(text).toContain('>1:05</span>')
    expect(live).toContain('End meeting &amp; get summary')
    expect(live).not.toContain('End meeting &amp;amp; get summary')
    expect(live).not.toContain('Stop meeting')
    expect(text).not.toContain('aria-label="Resume meeting"')
  })

  it('keeps the end label and omits pause when a live meeting cannot be paused', () => {
    const renders = [
      renderDock({ listening: true, paused: false, onToggleListen: () => undefined }),
      renderDock({
        listening: true,
        paused: false,
        startedAt: 0,
        liveNotice: '',
        onToggleListen: () => undefined
      }),
      renderDock({
        listening: true,
        paused: false,
        liveNotice: '   ',
        onToggleListen: () => undefined
      })
    ]

    for (const live of renders) {
      const text = decoded(live)
      expect(text).toContain('aria-label="End meeting & get summary"')
      expect(text).not.toContain('aria-label="Pause meeting"')
      expect(text).not.toContain('aria-label="Resume meeting"')
      expect(live).not.toContain('Stop meeting')
    }
  })

  it('names a paused live meeting Resume meeting and still uses the shared end label', () => {
    const paused = renderDock({
      listening: true,
      paused: true,
      startedAt: 0,
      liveNotice: null,
      onToggleListen: () => undefined,
      onTogglePause: () => undefined
    })
    const text = decoded(paused)

    expect(text).toContain('aria-label="Resume meeting"')
    expect(text).toContain('aria-label="End meeting & get summary"')
    expect(text).toContain('Meeting paused')
    expect(text).not.toContain('aria-label="Pause meeting"')
    expect(paused).not.toContain('Stop meeting')
  })

  it('still ends a paused meeting when pause was never offered', () => {
    const paused = renderDock({
      listening: true,
      paused: true,
      onToggleListen: () => undefined
    })
    const text = decoded(paused)

    expect(text).toContain('aria-label="End meeting & get summary"')
    expect(text).toContain('Meeting paused')
    expect(text).not.toContain('aria-label="Resume meeting"')
    expect(text).not.toContain('aria-label="Pause meeting"')
    expect(paused).not.toContain('Stop meeting')
  })

  it('keeps History named History while a live meeting has no transcript control', () => {
    const live = renderDock({
      listening: true,
      paused: false,
      onToggleListen: () => undefined,
      onHistory: () => undefined
    })
    const text = decoded(live)

    expect(text).toContain('aria-label="History"')
    expect(text).toContain('>History<')
    expect(text).toContain('aria-label="End meeting & get summary"')
    expect(live).not.toContain('Open History')
    expect(live).not.toContain('Stop meeting')
  })

  it('names the idle History control History', () => {
    const idle = renderDock({ onHistory: () => undefined, listening: false, paused: false })
    const text = decoded(idle)

    expect(text).toContain('aria-label="History"')
    expect(text).toContain('title="History"')
    expect(text).toContain('>History<')
    expect(idle).not.toContain('Open History')
    expect(text).not.toContain('aria-label="End meeting & get summary"')
    expect(idle).not.toContain('Stop meeting')
  })

  it('keeps Connect Dust as status text when Dust is not ready', () => {
    const markup = renderDock({ onSpotlightRef: () => undefined, spotlightReady: false })

    expect(markup).toContain('aria-label="Find similar past deals"')
    expect(markup).toContain('Find similar past deals: Connect Dust')
    expect(markup).not.toContain('aria-label="Find similar past deals: Connect Dust"')
    expect(markup).not.toContain('Connect Dust in Settings')
  })
})
