import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import type { LiveCoachApi } from '../lib/live-coach/use-live-coach'
import { RightEdgeSidecar } from './RightEdgeSidecar'

const quietCoach = {
  state: { status: 'off', cues: [], failures: 0, pausedUntilMs: 0 },
  done() {},
  notUseful() {},
  togglePause() {},
  userPaused: false,
  consentNeeded: false,
  enabled: false
} as LiveCoachApi

describe('the right-edge dock is the live coach switch', () => {
  it('shows that switch off, and the reason there is no result, when nothing can be heard', () => {
    const markup = renderToStaticMarkup(
      <RightEdgeSidecar
        open
        onOpen={() => undefined}
        onClose={() => undefined}
        coach={quietCoach}
        coachDock={{
          liveCoach: true,
          intensity: 'calm',
          external: true,
          internal: false,
          noAudio: true,
          orgOff: false,
          managed: false
        }}
      />
    )
    expect(markup).toContain('role="switch"')
    expect(markup).toContain('aria-label="Live coach"')
    expect(markup).toContain('aria-checked="false"')
    expect(markup).toContain(LIVE_COACH_COPY.settings.noAudio)
    expect(markup).not.toContain(LIVE_COACH_COPY.settings.calm)
    expect(markup).not.toContain('Coach settings')
    expect(markup).not.toContain('data-coach-status')
    expect(markup).not.toContain('Ask Métis anything')
  })

  it('shows the switch on and the result of that switch', () => {
    const markup = renderToStaticMarkup(
      <RightEdgeSidecar
        open
        onOpen={() => undefined}
        onClose={() => undefined}
        coach={{ ...quietCoach, enabled: true }}
        coachDock={{
          liveCoach: true,
          intensity: 'hard',
          external: false,
          internal: false,
          noAudio: false,
          orgOff: false,
          managed: false
        }}
      />
    )
    expect(markup).toContain('aria-checked="true"')
    expect(markup).toContain(LIVE_COACH_COPY.edgeWaiting)
    expect(markup).not.toContain('Pre-call brief')
    expect(markup).not.toContain(LIVE_COACH_COPY.settings.descriptionOn)
  })
})
