/**
 * Tony t277u, t280u, t283u: the chat stays at top center, the right edge is the coach,
 * and onboarding does not offer a right-side chat. These fail on 61321 until that split exists.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type PublicSettings } from '@shared/ipc'
import { applyReadTimeOverlay, resolveLiveBarPlacement } from '@shared/live-bar-placement'
import { RightEdgeSidecar } from '../../components/RightEdgeSidecar'
import { OnboardingAppearance } from '../../components/OnboardingAppearance'
import { Settings } from '../../components/Settings'

const appSrc = readFileSync(join(__dirname, '../../App.tsx'), 'utf8')
const mainSrc = readFileSync(join(__dirname, '../../../../main/index.ts'), 'utf8')

const ASK_MARKERS = [
  'Ask Métis',
  'right-edge-sidecar__chat',
  'What should I say next?',
  'Summarize the last few minutes',
  'Capture my screen',
  'aria-label="Open History"',
  'aria-label="Capture screen"',
  'aria-label="Open settings"',
  'aria-label="Mantu Intelligence"',
  'aria-label="Spotlight Ref"',
  'data-re-open-reader="answer"'
]

function dock(open: boolean): string {
  return renderToStaticMarkup(
    <RightEdgeSidecar
      open={open}
      onOpen={() => undefined}
      onClose={() => undefined}
      value="Draft a concise update"
      onChange={() => undefined}
      onSubmit={() => undefined}
      onToggleListen={() => undefined}
      onCapture={() => undefined}
      onHistory={() => undefined}
      onSettings={() => undefined}
      onOpenIntelligence={async () => ({ ok: true })}
      onSpotlightRef={() => undefined}
      onOpenReader={() => undefined}
      {...({ coach: <p data-coach-content="live">Offer the two-week pilot.</p> } as object)}
    />
  )
}

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>()
  return { ...react, useLayoutEffect: react.useEffect }
})

const stub = (): unknown =>
  new Proxy(() => undefined, {
    get: (_target, key) => (key === 'then' ? undefined : stub()),
    apply: () => new Promise(() => {})
  })

function renderSettings(tab: 'personalize' | 'coach'): string {
  const settings = PublicSettingsSchema.parse({
    ...DEFAULT_SETTINGS,
    hasApiKey: false,
    providerReady: true,
    visionReady: false,
    hasKeys: {},
    hasEncryption: true,
    resolvedMeetingsFolder: '/sandbox/Meetings',
    provider: 'cloudflare'
  }) as PublicSettings
  return renderToStaticMarkup(
    <Settings
      settings={settings}
      initialTab={tab}
      refreshSettings={async () => {}}
      patch={async () => settings}
      saveKey={async () => {}}
      recoverEncryptedProfile={async () => ({ ok: false })}
      clearKey={async () => {}}
      testKey={async () => ({ ok: true })}
      navigationGuard={{} as never}
    />
  )
}

describe('saved right edge migrates and Settings offers no chat position', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { navigator: { platform: 'MacIntel' }, toto: stub(), localStorage: undefined })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('reads a saved right edge as top center and keeps the other fields', () => {
    expect(resolveLiveBarPlacement({ overlayPlacement: 'right-edge' })).toBe('top-center')
    expect(resolveLiveBarPlacement({ overlayPlacement: 'top-center' })).toBe('top-center')
    const raw = { overlayPlacement: 'right-edge', temperature: 0.41 }
    applyReadTimeOverlay(raw)
    expect(raw.overlayPlacement).toBe('top-center')
    expect(raw.temperature).toBe(0.41)
  })

  it('Settings does not offer the right edge as a chat position', () => {
    const html = renderSettings('personalize')
    expect(html).not.toContain('data-placement-diagram="right-edge"')
    expect(html).not.toContain('>Right edge<')
  })
})

describe('right edge coach beside the top chat', () => {
  it('the dock renders coaching only, in peek or pinned, never chat', () => {
    for (const markup of [dock(true), dock(false)]) {
      for (const marker of ASK_MARKERS) expect(markup, marker).not.toContain(marker)
      expect(markup).not.toContain('<textarea')
      expect(markup).toMatch(/data-re-mode="(peek|pinned)"/)
      expect(markup).toContain('aria-label="Live coach"')
      expect(markup).toContain('data-coach-content="live"')
      expect(markup).toContain('Recording consent stays visible while coaching is on.')
      expect(markup).toContain('data-route-model')
      expect(markup).not.toContain('Claude Haiku, or Sonnet when Extra hard thinking is on.')
      expect(markup).not.toContain('Uses your cloud model.')
      expect(markup).not.toContain('Coaching stays on this device.')
    }
    expect(dock(true)).toContain('data-re-mode="pinned"')
    expect(dock(false)).toContain('data-re-mode="peek"')
  })

  it('hidden, peek and pinned refuse ask and chat', async () => {
    const mod = await import('./coaching-mode').catch(() => null)
    expect(mod).not.toBeNull()
    const reduce = mod!.reduceRightEdgeMode as (mode: string, event: { type: string }) => string
    expect(reduce('peek', { type: 'pin' })).toBe('pinned')
    expect(reduce('pinned', { type: 'hide' })).toBe('hidden')
    expect(reduce('hidden', { type: 'peek' })).toBe('peek')
    expect(reduce('pinned', { type: 'ask' })).toBe('pinned')
    expect(reduce('peek', { type: 'chat' })).toBe('peek')
    expect(reduce('pinned', { type: 'onboarding' })).toBe('hidden')
  })

  it('the top chat bar and the right coach are separate surfaces', () => {
    expect(appSrc).toContain('data-top-bar-width="880"')
    expect(appSrc).toContain('data-coach-dock="screen-right"')
    expect(appSrc).not.toContain('data-overlay-stage="chat-and-coach"')
    const stage = appSrc.slice(appSrc.indexOf('data-coach-dock="screen-right"'))
    expect(appSrc).toContain('data-chat-placement="top-center"')
    expect(appSrc.indexOf('<Bar')).toBeGreaterThan(-1)
    expect(stage.indexOf('<RightEdgeSidecar')).toBeGreaterThan(-1)
    const sidecar = stage.slice(
      stage.indexOf('<RightEdgeSidecar'),
      stage.indexOf('/>', stage.indexOf('<RightEdgeSidecar'))
    )
    expect(sidecar).toContain('coach={copilotBody}')
    expect(sidecar).not.toContain('onSubmit={submit}')
    expect(sidecar).not.toContain('onChange={setInput}')
    const bar = stage.slice(stage.indexOf('<Bar'), stage.indexOf('/>', stage.indexOf('<Bar')))
    expect(bar).not.toContain('copilotBody')
    expect(appSrc).not.toMatch(/rightEdgeDockVisible \? \(\s*<RightEdgeSidecar/)
    const ask = appSrc.slice(appSrc.indexOf("if (a === 'ask') {"), appSrc.indexOf("else if (a === 'hide')"))
    expect(ask).not.toContain('rightEdgePresentation')
    const reveal = mainSrc.slice(
      mainSrc.indexOf('if (!w.isVisible() || islandResting)'),
      mainSrc.indexOf("reveal('hotkey'")
    )
    expect(reveal).not.toContain('noteIslandReveal')
  })
})

describe('Coach settings and onboarding', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { navigator: { platform: 'MacIntel' }, toto: stub(), localStorage: undefined })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('the Coach tab holds the live coach controls and never an Opus model', () => {
    const html = renderSettings('coach')
    expect(html).toContain('Auto-answer')
    expect(html).toContain('Instant suggestions')
    expect(html).toContain('Quiet mode')
    expect(html).toContain('Extra hard thinking')
    expect(html).toContain('Cloud coach')
    expect(html).toContain('Uses a stronger model for the coach and top bar. Slower, deeper answers.')
    expect(html).toContain('@cf/deepseek-ai/deepseek-v4-flash-0731')
    expect(html).not.toMatch(/claude-opus/i)
    expect(html).not.toMatch(/parakeet|whisper/i)
  })

  it('onboarding explains the coach and does not render a right-side option', () => {
    const markup = renderToStaticMarkup(
      <OnboardingAppearance
        value="bar"
        locked={false}
        placement="right-edge"
        placementLocked={false}
        onChange={() => undefined}
        onPlacementChange={() => undefined}
      />
    )
    expect(markup).toContain('Métis Coach')
    expect(markup).not.toContain('>Right edge<')
    expect(markup).not.toContain('data-edge-drawer')
    expect(markup).not.toContain('data-edge-tab')
    expect(markup).not.toContain('data-edge-glow')
    expect(markup).not.toContain('Where should Métis sit?')
  })
})
