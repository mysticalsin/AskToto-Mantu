import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readAppCss } from '../../../../scripts/lib/read-app-css.mjs'
import { flattenSource } from '../../../../scripts/lib/source-layout'
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Browser, Page } from 'playwright'
import { build, type Rollup } from 'vite'
import react from '@vitejs/plugin-react'
import { RIGHT_EDGE_DRAWER_WIDTH, RIGHT_EDGE_TAB_WIDTH } from '@shared/right-edge-geometry'
import { RIGHT_EDGE_STRINGS } from '../lib/right-edge/strings'
import { useAnswerContainer } from '../features/answer/AnswerContainer'
import {
  RightEdgeAnswerSummary,
  RightEdgeSidecar,
  SidecarChat,
  dockEscapeHides,
  rightEdgeAnswerPreview
} from './RightEdgeSidecar'
import { readModuleSource } from '../../../test-helpers/module-source'

function readAppSurface(): string {
  return ['AppGates', 'useOverlayChrome', 'useGlobalHotkeys', 'BarContainer']
    .map((name) => readModuleSource(__dirname, `../features/bar/${name}`).text)
    .concat(readModuleSource(__dirname, '../features/answer/AnswerContainer').text)
    .concat(readModuleSource(__dirname, '../App').text)
    .join('\n')
    .replace(/\r\n/g, '\n')
}

const sidecar = readFileSync(join(__dirname, './RightEdgeSidecar.tsx'), 'utf8')
const answer = readFileSync(join(__dirname, './Answer.tsx'), 'utf8')
const app = readAppSurface()
const css = readAppCss()

function findElement(node: ReactNode, type: string): ReactElement<Record<string, unknown>> | null {
  if (!isValidElement(node)) return null
  if (node.type === type) return node as ReactElement<Record<string, unknown>>
  for (const child of Children.toArray(node.props.children)) {
    const found = findElement(child, type)
    if (found) return found
  }
  return null
}

describe('right-edge dock', () => {
  afterEach(() => vi.useRealTimers())
  it('uses the supplied controlled conversation route and sends an uncomposed Enter exactly once', () => {
    const changes: string[] = []
    let submissions = 0
    const chat = SidecarChat({
      value: 'Draft a concise update',
      onChange: (value) => changes.push(value),
      onSubmit: () => {
        submissions += 1
      }
    })

    const markup = renderToStaticMarkup(chat)
    expect(markup).toContain('aria-label="Ask Métis"')
    expect(markup).toContain('aria-label="Ask Métis anything"')
    expect(markup).toContain('Draft a concise update')

    const input = findElement(chat, 'textarea')
    const form = findElement(chat, 'form')
    expect(input).not.toBeNull()
    expect(form).not.toBeNull()

    ;(input!.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'Turn this into next steps' }
    })
    let prevented = false
    ;(
      input!.props.onKeyDown as (event: {
        key: string
        shiftKey: boolean
        nativeEvent: { isComposing: boolean }
        preventDefault: () => void
      }) => void
    )({
      key: 'Enter',
      shiftKey: false,
      nativeEvent: { isComposing: false },
      preventDefault: () => {
        prevented = true
      }
    })

    expect(changes).toEqual(['Turn this into next steps'])
    expect(prevented).toBe(true)
    expect(submissions).toBe(1)

    ;(
      input!.props.onKeyDown as (event: {
        key: string
        shiftKey: boolean
        nativeEvent: { isComposing: boolean }
        preventDefault: () => void
      }) => void
    )({
      key: 'Enter',
      shiftKey: false,
      nativeEvent: { isComposing: true },
      preventDefault: () => {
        throw new Error('IME Enter must not submit or prevent composition')
      }
    })
    expect(submissions).toBe(1)

    ;(form!.props.onSubmit as (event: { preventDefault: () => void }) => void)({
      preventDefault: () => undefined
    })
    expect(submissions).toBe(2)
  })

  it('stops a summary being written, and sends instead once a question is typed', () => {
    let stopped = 0
    const chat = (value: string): ReactNode =>
      SidecarChat({
        value,
        onChange: () => undefined,
        onSubmit: () => undefined,
        onStop: () => {
          stopped += 1
        },
        stoppable: true
      })
    const stop = findElement(chat(''), 'button')!.props
    expect(stop).toMatchObject({ type: 'button', 'aria-label': 'Stop summary' })
    ;(stop.onClick as () => void)()
    expect(stopped).toBe(1)
    expect(findElement(chat(''), 'textarea')!.props.disabled).toBe(false)
    const send = findElement(chat('Who signs it?'), 'button')!.props
    expect(send).toMatchObject({ type: 'submit', 'aria-label': 'Ask Métis', disabled: false })
    expect(send.onClick).toBeUndefined()
  })

  it('renders the supplied answer inside an accessible vertical dock', () => {
    const markup = renderToStaticMarkup(
      <RightEdgeSidecar
        open
        onOpen={() => undefined}
        onClose={() => undefined}
        value="What changed?"
        onChange={() => undefined}
        onSubmit={() => undefined}
        body={<p>Current answer</p>}
        onToggleListen={() => undefined}
        onCapture={() => undefined}
        onOpenIntelligence={async () => ({ ok: true })}
        onSpotlightRef={() => undefined}
        spotlightReady
        onHistory={() => undefined}
        onSettings={() => undefined}
        liveNotice="Microphone needs input. Check your microphone connection."
      />
    )

    expect(markup).toContain('aria-label="Métis"')
    expect(markup).toContain('aria-label="Métis response"')
    expect(markup).toContain('aria-live="polite"')
    expect(markup).toContain('Current answer')
    expect(markup).toContain('Start listening')
    expect(markup).toContain('Capture screen')
    expect(markup).toContain('Mantu Intelligence')
    expect(markup).toContain('Find similar past deals')
    expect(markup).toContain('Microphone needs input. Check your microphone connection.')
    expect(markup).toContain('data-right-edge-status="Ready"')
    expect(markup).toContain('data-right-edge-action-rail="true"')
    expect(markup).toContain('aria-label="Start listening"')
    expect(markup).toContain('aria-label="Capture screen"')
    expect(markup).toContain('aria-label="Mantu Intelligence"')
    expect(markup).toContain('aria-label="Find similar past deals"')
    expect(markup).toContain('aria-label="Open settings"')
    expect(markup).toContain('aria-label="History"')
    expect(markup).toContain('History')
  })

  it('RE-L05: a right-edge answer is summarised in the dock and mounts in full only in the Reader', () => {
    const token = 'metisrightedge'.repeat(12)
    const longAnswer = [
      '## Sidecar layout check',
      `The dock must never hold this paragraph: ${token}`,
      '```ts\nconst wide = 1\n```',
      '| Surface | Behavior |',
      '| --- | --- |',
      '| Dock | Summary only |'
    ].join('\n\n')
    const markup = renderToStaticMarkup(
      <RightEdgeSidecar
        open
        onOpen={() => undefined}
        onClose={() => undefined}
        body={<RightEdgeAnswerSummary text={longAnswer} streaming={false} strings={RIGHT_EDGE_STRINGS.en} />}
        onOpenReader={() => undefined}
      />
    )
    expect(markup).toContain('aria-label="Métis response"')
    expect(markup).toContain('data-re-answer-summary')
    expect(markup).toContain('Sidecar layout check')
    expect(markup).toContain('data-re-open-reader="answer"')
    expect(markup).not.toContain(token)
    expect(markup).not.toContain('<pre')
    expect(markup).not.toContain('<table')
    expect(markup).not.toContain('<h2')

    // App hands the dock the summary on the right edge, the Bar the full body elsewhere, and the Reader the full
    // answer body.
    expect(app).toMatch(
      /const barBody =\s*!answerView \|\| collapsed \? undefined\s*: !rightEdgePresentation \? \(?\s*body\s*\)?\s*: islandAnswer \? \(?\s*<RightEdgeAnswerSummary\s/
    )
    expect(app).toMatch(
      /rightEdgeReaderKind === 'answer' \?\s*\(\s*answerView \?\s*\(?\s*body\s*\)?\s*:\s*\(?\s*answerBody\s*\)?\s*\)/
    )
  })

  it('previews the first readable answer line as plain text, never a code fence or a table row', () => {
    expect(rightEdgeAnswerPreview('## **Quicksort** in `TypeScript`\n\nBody')).toBe('Quicksort in TypeScript')
    expect(rightEdgeAnswerPreview('```ts\nconst x = 1\n```\n\n- See [the docs](https://example.com) now')).toBe(
      'See the docs now'
    )
    expect(rightEdgeAnswerPreview('| a | b |\n| --- | --- |\n\n> Quoted _note_')).toBe('Quoted note')
    expect(rightEdgeAnswerPreview('1. Rename snake_case_name')).toBe('Rename snake_case_name')
    expect(rightEdgeAnswerPreview('')).toBe('')
    const long = rightEdgeAnswerPreview('word '.repeat(60))
    expect(long.length).toBeLessThanOrEqual(140)
    expect(long.endsWith('…')).toBe(true)
    const streaming = renderToStaticMarkup(<RightEdgeAnswerSummary text="" streaming strings={RIGHT_EDGE_STRINGS.fr} />)
    expect(streaming).toContain(RIGHT_EDGE_STRINGS.fr.answerPending)
    const failed = renderToStaticMarkup(
      <RightEdgeAnswerSummary text="" streaming={false} error="Provider unavailable." strings={RIGHT_EDGE_STRINGS.en} />
    )
    expect(failed).toContain('Provider unavailable.')
  })

  it('keeps live meeting pause and transcript controls reachable without widening the action rail', () => {
    vi.useFakeTimers()
    vi.setSystemTime(120_000)
    const live = renderToStaticMarkup(
      <RightEdgeSidecar
        open
        onOpen={() => undefined}
        onClose={() => undefined}
        listening
        paused={false}
        startedAt={55_000}
        onToggleListen={() => undefined}
        onTogglePause={() => undefined}
        onTranscript={() => undefined}
        transcriptShown={false}
        onHistory={() => undefined}
      />
    )
    expect(live).toContain('aria-label="Meeting controls"')
    expect(live).toContain('aria-label="Meeting duration"')
    expect(live).toContain('>1:05</span>')
    expect(live).toContain('data-right-edge-status="Listening"')
    expect(live).toContain('aria-label="Pause meeting"')
    expect(live).toContain('aria-label="Stop meeting"')
    expect(live).toContain('aria-label="Show transcript"')
    expect(live).not.toContain('aria-label="History"')

    const paused = renderToStaticMarkup(
      <RightEdgeSidecar
        open
        onOpen={() => undefined}
        onClose={() => undefined}
        listening
        paused
        startedAt={55_000}
        onToggleListen={() => undefined}
        onTogglePause={() => undefined}
        onTranscript={() => undefined}
        transcriptShown
        onHistory={() => undefined}
      />
    )
    expect(paused).toContain('data-right-edge-status="Paused"')
    expect(paused).toContain('aria-label="Resume meeting"')
    expect(paused).toContain('aria-label="Hide transcript"')
    expect(paused).toContain('aria-pressed="true"')
    expect(paused).not.toContain('aria-label="Pause meeting"')
  })

  it('keeps meeting time stable across a parked dock and starts the next meeting at zero', () => {
    vi.useFakeTimers()
    const renderClock = (startedAt: number, paused: boolean, pausedMs: number, pausedAt: number | null): string =>
      renderToStaticMarkup(
        <RightEdgeSidecar
          open
          onOpen={() => undefined}
          onClose={() => undefined}
          listening
          paused={paused}
          startedAt={startedAt}
          pausedMs={pausedMs}
          pausedAt={pausedAt}
          onToggleListen={() => undefined}
        />
      )

    vi.setSystemTime(100_000)
    expect(renderClock(1_000, true, 0, 85_000)).toContain('>1:24</span>')
    // This is a fresh render after the sidecar was parked, not an update to its prior clock instance.
    vi.setSystemTime(130_000)
    expect(renderClock(1_000, true, 0, 85_000)).toContain('>1:24</span>')
    vi.setSystemTime(150_000)
    expect(renderClock(1_000, false, 55_000, null)).toContain('>1:34</span>')
    vi.setSystemTime(175_000)
    expect(renderClock(170_000, false, 0, null)).toContain('>0:05</span>')
  })

  it('keeps microphone failure and degraded-capture notices accurate in the compact dock', () => {
    const visibleNotice = (liveNotice: string): string => {
      const markup = renderToStaticMarkup(
        <RightEdgeSidecar open onOpen={() => undefined} onClose={() => undefined} liveNotice={liveNotice} />
      )
      const attribute = liveNotice.replaceAll('&', '&amp;').replaceAll("'", '&#x27;')
      expect(markup).toContain(`aria-label="${attribute}"`)
      return markup.match(/class="right-edge-sidecar__status-notice"[^>]*>([^<]*)<\/p>/)?.[1] ?? ''
    }

    expect(visibleNotice('Mic silent · check input')).toBe('Mic silent · check input')
    expect(visibleNotice('Microphone input stopped (device disconnected or sleep); reconnecting automatically…')).toBe(
      'Mic lost · reconnecting'
    )
    expect(visibleNotice('Could not start the microphone. Check Windows microphone access.')).toBe(
      'Mic unavailable · check access'
    )
    expect(visibleNotice("Couldn't start the microphone. Check Microphone access in System Settings.")).toBe(
      'Mic unavailable · check access'
    )
    expect(
      visibleNotice(
        'Microphone input stopped and could not reconnect. Connect or choose a microphone, and Métis will try again.'
      )
    ).toBe('Mic lost · connect a microphone')
    expect(
      visibleNotice(
        "Couldn't start the microphone because another app is using it. Close that app or choose another microphone in Settings → Speech & dictation, then try again."
      )
    ).toBe('Mic in use by another app')
    expect(
      visibleNotice(
        'No microphone was found. Connect one or choose another in Settings → Speech & dictation, then try again.'
      )
    ).toBe('No microphone found')
    expect(visibleNotice('Microphone unavailable. Listening to system audio only.')).toBe(
      'Mic unavailable · system audio only'
    )
    expect(visibleNotice('System audio needs Screen Recording permission. Listening to microphone only.')).toBe(
      'System audio needs Screen Recording permission. Listening to microphone only.'
    )
  })
  it('does not expose an inert dismissal control while the dock must remain open', () => {
    const markup = renderToStaticMarkup(
      <RightEdgeSidecar
        open
        canClose={false}
        onOpen={() => undefined}
        onClose={() => undefined}
        value="Draft"
        onChange={() => undefined}
        onSubmit={() => undefined}
      />
    )
    expect(markup).not.toContain('aria-label="Close Métis"')
    expect(markup).not.toContain('aria-label="Hide Métis"')
    expect(markup).toContain('tabindex="-1"')
    expect(markup).toContain('aria-hidden="true"')
  })

  it('offers a visible Hide toward the edge with a draft and during a meeting, and Escape hides except mid-composition', () => {
    // Owner report: with a draft, a live meeting, a toast or a capture the dock had no Close and no Escape.
    for (const props of [{ value: 'Draft kept on Hide' }, { listening: true, onToggleListen: () => undefined }]) {
      const markup = renderToStaticMarkup(
        <RightEdgeSidecar
          open
          canClose
          onOpen={() => undefined}
          onClose={() => undefined}
          onChange={() => undefined}
          onSubmit={() => undefined}
          {...props}
        />
      )
      expect(markup).toContain('aria-label="Hide Métis"')
      expect(markup).toContain('title="Hide"')
    }
    expect(sidecar).toContain('<ChevronRight')
    expect(sidecar).not.toContain('<ChevronLeft')
    expect(dockEscapeHides({ key: 'Escape', isComposing: false }, true)).toBe(true)
    expect(dockEscapeHides({ key: 'Escape', isComposing: true }, true)).toBe(false)
    expect(dockEscapeHides({ key: 'Escape', isComposing: false }, false)).toBe(false)
    expect(dockEscapeHides({ key: 'Enter', isComposing: false }, true)).toBe(false)
    // The dock is always able to park while it is shown; closeRightEdgeDock keeps the draft.
    expect(app).toMatch(
      /const closeRightEdgeDock = useCallback\(\(\): void => \{[\s\S]*?if \(!overlayIdle\) parkCurrentOverlayAfterHide\(\)/
    )
  })

  it('keeps Find similar past deals discoverable without claiming Dust is connected', () => {
    const markup = renderToStaticMarkup(
      <RightEdgeSidecar
        open
        onOpen={() => undefined}
        onClose={() => undefined}
        onSpotlightRef={() => undefined}
        spotlightReady={false}
      />
    )

    expect(markup).toContain('Find similar past deals')
    expect(markup).toContain('Connect Dust')
  })

  it('receives the current app-owned paths rather than a duplicate chat or control route', () => {
    const rightEdgeCalls = app.match(/<RightEdgeSidecar[\s\S]*?\/>/g) ?? []
    // M2-0431: one dock element whose `open` follows the park, never a parked and a revealed copy.
    expect(rightEdgeCalls).toHaveLength(1)
    expect(rightEdgeCalls[0]).toContain('open={!overlayPeeked}')
    for (const call of rightEdgeCalls) {
      expect(call).toContain('value={input}')
      expect(call).toContain('onChange={setInput}')
      expect(call).toMatch(/onSubmit=\{(?:submit|handleBarSubmit)\}/)
      expect(call).toContain('onStop={onStop}')
      expect(call).toContain('onClose={closeRightEdgeDock}')
      expect(call).toContain('canClose={rightEdgeDockVisible}')
      expect(call).toContain('focusSignal={focusSignal}')
      expect(call).toContain('body={barBody}')
      expect(call).toContain('onToggleListen={toggleListen}')
      expect(call).toContain('paused={listen.paused}')
      expect(call).toContain('startedAt={meetingStartRef.current}')
      expect(call).toContain('pausedMs={meetingPauseRef.current.pausedMs}')
      expect(call).toContain('pausedAt={meetingPauseRef.current.pausedAt}')
      expect(call).toContain('onTogglePause={onTogglePause}')
      expect(call).toContain('onTranscript={toggleTranscript}')
      expect(call).toContain("transcriptShown={view === 'copilot' && !collapsed && transcriptShown}")
      expect(call).toContain('onCapture={capture}')
      expect(call).toContain('onOpenIntelligence={openIntelligenceDashboard}')
      expect(call).toContain('onSpotlightRef={spotlightRef}')
      expect(call).toContain('spotlightReady={spotlightRefReady}')
      expect(call).toContain('onHistory={onBarHistory}')
      expect(call).toContain('onSettings={onBarSettings}')
      expect(call).toContain('liveNotice={liveError}')
    }
    // A new clock at every start and at a new chat, except while the meeting it leaves still drains.
    expect(app.match(/[=:] freshMeetingPauseClock\(\)/g)).toHaveLength(2)
    expect(app).toContain('meetingPauseRef.current = setMeetingPaused(meetingPauseRef.current')
    expect(app).toMatch(
      /const toggleTranscript = useCallback\(\(\) => \{\s*if \(view !== 'copilot' \|\| collapsed\) \{\s*setTranscriptShown\(true\)\s*setCollapsed\(false\)\s*setView\('copilot'\)/
    )
    expect(app).toContain('const openIntelligenceDashboard = useCallback')
    expect(app).toContain('window.toto.brainOpenDashboard()')
    expect(app).toContain('minimizeForIntelligence()')
  })

  it('keeps a narrow accessible rail and a single fixed-composer body scroller without mounting Bar', () => {
    // D8a (M2-0202): the rail and drawer widths are the main process's, from the shared geometry authority.
    expect(RIGHT_EDGE_TAB_WIDTH).toBe(52)
    expect(RIGHT_EDGE_DRAWER_WIDTH).toBe(384)
    const rendered = renderToStaticMarkup(<RightEdgeSidecar open onOpen={() => undefined} onClose={() => undefined} />)
    expect(rendered).toContain(`width:${RIGHT_EDGE_TAB_WIDTH}px`)
    expect(rendered).toContain(`max-width:${RIGHT_EDGE_DRAWER_WIDTH}px`)
    expect(sidecar).not.toMatch(/const RIGHT_EDGE_(TAB|DRAWER)_WIDTH/)
    expect(sidecar).toMatch(/aria-label="Open Métis"/)
    expect(sidecar).toMatch(/aria-expanded=\{open\}/)
    expect(sidecar).toMatch(/role="complementary"/)
    expect(sidecar).toMatch(/aria-label="Métis"/)
    expect(sidecar).not.toContain('Métis command')
    expect(sidecar).not.toContain('useCommandMic')
    expect(sidecar).not.toContain('Test microphone access')
    expect(sidecar).toContain('event.nativeEvent.isComposing')
    expect(sidecar).toContain("'right-edge-sidecar__action--icon'")
    expect(sidecar).toMatch(/onKeyDown/)
    expect(sidecar).toMatch(/event\.key === 'Escape'/)
    expect(sidecar).toMatch(/const close = \(\): void => \{[\s\S]*?cancelPendingCommand\(\)[\s\S]*?onClose\(\)/)
    expect(css).toMatch(/\.right-edge-sidecar__body \{[\s\S]*?overflow-y: auto/)
    expect(css).toMatch(/\.right-edge-sidecar__body \{[\s\S]*?overflow-x: hidden/)
    expect(css).toMatch(/\.right-edge-sidecar__drawer-scroll \{[\s\S]*?overflow: hidden/)
    expect(css).toMatch(/\.right-edge-sidecar__drawer \{[\s\S]*?z-index: 2/)
    expect(css).toMatch(/\.right-edge-sidecar__rail \{[\s\S]*?width: 12px/)
    expect(css).toMatch(/prefers-reduced-motion/)
    expect(app).toContain('const rightEdgeDockVisible = rightEdgePresentation && !isPanelBody')
    // The drawer is absolutely positioned, so its host must own the native sidecar height. Otherwise
    // the root hugs a sibling setup CTA and clips the dock to a thin strip at the top of the window.
    expect(app).toMatch(/rightEdgeDockVisible \? 'h-full min-h-0' : ''/)
    expect(app).toMatch(
      /overlayPeeked\s*\?\s*'p-0'\s*:\s*rightEdgeDockVisible\s*\?\s*'p-0'\s*:\s*overlayShowsSettingsSheet/
    )
    expect(flattenSource(app)).toContain(flattenSource('settings && !rightEdgeDockVisible && !settings.providerReady'))
    expect(app).toMatch(/rightEdgeDockVisible \? 'h-full' : ''/)
    expect(app).toMatch(
      /rightEdgeDockVisible\s*\?\s*\(\s*<RightEdgeSidecar[\s\S]*?\)\s*:\s*rightEdgePresentation\s*\?\s*null\s*:\s*\(?\s*<Bar/
    )
    expect(sidecar).not.toMatch(/window\.toto\.resize/)
    expect(sidecar).toContain('tabIndex={open ? -1 : 0}')
    expect(sidecar).toContain('aria-hidden={open || undefined}')
    // D4 (M2-0202): the composer focus on an explicit open is synchronous and a hover reveal never focuses;
    // the RE-K01 rows below drive that in Chromium.
    expect(sidecar).toContain('data-right-edge-status={')
    expect(sidecar).toContain('right-edge-sidecar__header-back')
    expect(sidecar).toContain('data-right-edge-action-rail="true"')
    expect(sidecar).toContain('aria-label={label}')
    expect(sidecar).toContain('liveNotice?: string | null')
    expect(sidecar).toContain('{liveNotice ?')
    expect(sidecar).toContain('aria-label={HISTORY_LABEL}')
    expect(sidecar.indexOf('right-edge-sidecar__body')).toBeLessThan(sidecar.indexOf('right-edge-sidecar__actions'))
    expect(sidecar.indexOf('right-edge-sidecar__actions')).toBeLessThan(sidecar.indexOf('right-edge-sidecar__composer'))
    expect(css).toMatch(/\.right-edge-sidecar__drawer \{[\s\S]*?border-radius:\s*16px/)
    expect(css).toMatch(/\.right-edge-sidecar__action-rail \{[\s\S]*?display:\s*flex/)
    expect(css).toMatch(/\.right-edge-sidecar__history \{[\s\S]*?margin-left:\s*auto/)
    expect(css).toMatch(/\.right-edge-sidecar__status-notice \{[\s\S]*?text-overflow:\s*ellipsis/)
    expect(sidecar).toContain('right-edge-sidecar__action--icon')
    expect(sidecar).toContain('className="right-edge-sidecar__chat-input no-drag"')
    expect(css).toMatch(/\.right-edge-sidecar__chat-input:focus-visible \{[\s\S]*?outline:\s*2px solid/)
    expect(css).toMatch(/\.right-edge-sidecar__chat-input:focus-visible \{[\s\S]*?outline-offset:\s*2px/)
    expect(sidecar).toContain('className="right-edge-sidecar__status-notice"')
    expect(sidecar).toContain("return 'Mic silent · check input'")
    expect(sidecar).toContain("return 'Transcription repair'")
    expect(css).not.toMatch(/@keyframes right-edge-sidecar-zone-in/)
    const rightEdgeSpring = css.slice(
      css.indexOf('@keyframes overlay-spring-in-right'),
      css.indexOf('@keyframes overlay-spring-out-right')
    )
    expect(rightEdgeSpring).toContain('transform: translateX(10px);')
    expect(rightEdgeSpring).not.toContain('scale(')
    const onboardingEdgePreviewSpring = css.slice(
      css.indexOf('@keyframes onboard-edge-preview-in'),
      css.indexOf('@keyframes onboard-edge-preview-out')
    )
    expect(onboardingEdgePreviewSpring).toContain('transform: translateX(12px);')
    expect(onboardingEdgePreviewSpring).not.toContain('scale(')
    expect(css).toMatch(/\.right-edge-sidecar__answer \{[\s\S]*?width: 100%/)
    expect(css).toMatch(/\.answer--sidecar \{[\s\S]*?min-width: 0/)
    expect(css).toMatch(/\.answer--sidecar \.md pre \{[\s\S]*?overflow-x: auto/)
    expect(css).toMatch(/\.answer--sidecar \.md table \{[\s\S]*?table-layout: fixed/)
    expect(css).toMatch(/\.answer--sidecar \.md :where\(th, td\) \{[\s\S]*?overflow-wrap: anywhere/)
    expect(answer).toContain("variant?: 'default' | 'sidecar'")
    expect(answer).toContain("variant === 'sidecar'")
    expect(answer).toContain('answer__footer-row')
    const variants = useAnswerContainer.toString().match(/rightEdgePresentation \? ['"]sidecar['"] : ['"]default['"]/g)
    expect(variants).toHaveLength(2)
    expect(app).toContain('const showWideMeetingChrome = showListeningChrome && !rightEdgeDockVisible')
    expect(app).toContain("const rightEdgeDismissalLockRef = useRef<RightEdgeDismissalLockState>('open')")
    expect(flattenSource(app)).toContain(
      flattenSource("reduceRightEdgeDismissalLock(rightEdgeDismissalLockRef.current, { type: 'explicit-close' })")
    )
    expect(app).toContain("type: 'park-settled'")
    expect(app).toContain("railHovering: rootElementRef.current?.matches(':hover') === true")
    expect(app).toContain(
      'shouldIgnoreRightEdgeNativeHover(rightEdgeDismissalLockRef.current, d.restoredFromParkedRail)'
    )
    expect(app).toMatch(
      /reduceRightEdgeDismissalLock\(\s*rightEdgeDismissalLockRef\.current,\s*\{\s*type:\s*'native-hover-restored'\s*\}/
    )
    expect(app).toMatch(
      /const onOverlayPointerEnter = useCallback\(\(\) => \{[\s\S]*?reduceRightEdgeDismissalLock\([\s\S]*?\{\s*type:\s*'renderer-pointer-enter'\s*\}/
    )
    expect(app).toMatch(/if \(nextLock !== 'open'\) return\s+setRightEdgeDockDismissed\(false\)/)
    expect(app).not.toContain("if (nextLock === 'open') setRightEdgeDockDismissed(false)")
    expect(app).toMatch(
      /const onOverlayPointerLeave = useCallback\(\(\) => \{[\s\S]*?const previousLock = rightEdgeDismissalLockRef\.current[\s\S]*?reduceRightEdgeDismissalLock\(previousLock, \{ type: 'renderer-pointer-leave' \}\)[\s\S]*?previousLock === 'closing' && nextLock === 'closing'/
    )
    expect(app.slice(app.indexOf("if (a === 'ask')")).slice(0, 800)).toContain("type: 'explicit-reveal'")
    expect(app).toMatch(/\{showWideMeetingChrome && \(\s*<QuickActions/)
    expect(app).toMatch(/\{showWideMeetingChrome && liveError/)
  })

  it('renders each action only through an explicit real handler and keeps opaque proposals cancellable', () => {
    expect(sidecar).toMatch(/\{listening && onToggleListen \? \(/)
    expect(sidecar).toMatch(/\{!listening && onToggleListen \? \(/)
    expect(sidecar).toMatch(/\{onTogglePause \? \(/)
    expect(sidecar).toMatch(/\{listening && onTranscript \? \(/)
    expect(sidecar).toMatch(/\{onCapture \? \(/)
    expect(sidecar).toMatch(/\{onOpenIntelligence \? \(/)
    expect(sidecar).toMatch(/\{onSpotlightRef \? \(/)
    expect(sidecar).toMatch(/\{onSettings \? \(/)
    expect(sidecar).toContain('cancelMetisCommand')
    expect(sidecar).toContain('It cannot be approved here.')
    expect(sidecar).not.toContain('Confirm pending action')
  })

  it('summons a parked right-edge dock immediately without switching to top-center Bar chrome', () => {
    const askHotkeyAt = app.indexOf("if (a === 'ask')")
    expect(askHotkeyAt).toBeGreaterThan(-1)
    const askHotkey = app.slice(askHotkeyAt, askHotkeyAt + 800)

    expect(askHotkey).toContain("dispatchAutoHide({ type: 'reveal-now' })")
    expect(askHotkey).toContain('setCollapsed(false)')
    expect(askHotkey).toContain('setFocusSignal')
    expect(askHotkey).not.toContain('metis-command')
    expect(app).toContain("overlaySpringClassName(overlaySpring, rightEdgePresentation ? 'right' : 'top')")
    expect(css).toMatch(/\.overlay-spring--edge-right/)
    expect(css).toMatch(/\.overlay-spring--in \.right-edge-sidecar__drawer/)
  })

  it('reconciles a native cursor-watch reveal with the parked right-edge renderer', () => {
    const cursorHoverAt = app.indexOf('window.toto.onOverlayCursorHover?.((d) => {')
    expect(cursorHoverAt).toBeGreaterThan(-1)
    const cursorHover = app.slice(cursorHoverAt, cursorHoverAt + 1400)

    expect(cursorHover).toContain('if (d.hovering)')
    expect(cursorHover).toContain(
      'shouldIgnoreRightEdgeNativeHover(rightEdgeDismissalLockRef.current, d.restoredFromParkedRail)'
    )
    expect(cursorHover).toContain('reduceRightEdgeDismissalLock(')
    expect(flattenSource(cursorHover)).toContain(flattenSource("{ type: 'native-hover-restored' }"))
    expect(cursorHover).toContain('setRightEdgeDockDismissed(false)')
    expect(cursorHover).toContain("dispatchAutoHide({ type: 'reveal-now' })")
  })

  it('renders the rail when main parks the dock itself, and a summon reopens it with the composer focused', () => {
    // Needs the Electron page, so the RE-HIDE rows in scripts/qa/packaged-smoke.mjs prove the behavior;
    // this pins the wiring those rows depend on.
    const cursorHoverAt = app.indexOf('window.toto.onOverlayCursorHover?.((d) => {')
    const cursorHover = app.slice(cursorHoverAt, cursorHoverAt + 2400)
    // Hide keeps its drawer mounted while the page is collapsed: a main park must render the rail even when
    // the page had already collapsed, or the parked window holds an open drawer.
    expect(cursorHover).toMatch(
      /if \(d\.parked && rightEdgePresentation\) \{\s*wasRevealedRef\.current = false\s*setRightEdgeDockDismissed\(true\)\s*setOverlaySpring\('rest'\)/
    )
    expect(cursorHover).not.toContain('d.parked && rightEdgePresentation && overlayRevealedRef.current')
    const askAt = app.indexOf("if (a === 'ask') {")
    const ask = app.slice(askAt, askAt + 800)
    expect(ask).toContain('setFocusSignal((x) => x + 1)')
    expect(ask).toMatch(
      /if \(rightEdgePresentation\) \{[\s\S]*?\{\s*type:\s*'explicit-reveal'\s*\}[\s\S]*?setRightEdgeDockDismissed\(false\)[\s\S]*?dispatchAutoHide\(\{\s*type:\s*'reveal-now'\s*\}\)/
    )
    expect(sidecar).toContain('}, [open, focusSignal])')
    expect(app).toMatch(
      /\} else if \(rightEdgePresentation\) \{\s*\/\/[^\n]*\n\s*closeRightEdgeDock\(\)\s*\} else \{\s*void window\.toto\.hide\(\)/
    )
  })

  it('guards a dirty recap before it launches and collapses for the standalone Intelligence dashboard', () => {
    expect(app).toMatch(
      /const approveReviewNav = useCallback\([\s\S]*?async \(\): Promise<boolean> => confirmReviewNavigation\(\),[\s\S]*?\[confirmReviewNavigation\]/
    )
    expect(app).toMatch(
      /const openIntelligenceDashboard = useCallback\(async[\s\S]*?if \(!\(await approveReviewNav\(\)\)\)\s*return/
    )
    expect(app).toContain('Save or discard the recap before opening Mantu Intelligence.')
    expect(app).toMatch(/window\.toto\.brainOpenDashboard\(\)[\s\S]*?minimizeForIntelligence\(\)/)
    expect(app).toMatch(
      /const closeRightEdgeDock = useCallback\(\(\): void => \{[\s\S]*?forceParkAfterHideRef\.current = true[\s\S]*?dispatchAutoHide\(\{ type: 'collapse-now' \}\)/
    )
    expect(app).toMatch(
      /const minimizeForIntelligence = useCallback\(\(\): void => \{[\s\S]*?if \(rightEdgePresentation\) closeRightEdgeDock\(\)/
    )
    expect(app).toContain('const [rightEdgeDockDismissed, setRightEdgeDockDismissed] = useState(false)')
    expect(app).toMatch(
      /const overlaySurfaceRevealed = rightEdgePresentation && rightEdgeDockDismissed \? false : overlayRevealed/
    )
    expect(app).toMatch(/const edgeDockParked = rightEdgePresentation && rightEdgeDockDismissed/)
    expect(app).toMatch(
      /const overlayPeeked =\s*\(edgeDockParked && overlaySpring === 'rest'\) \|\|[\s\S]*?overlayShowPeek/
    )
    // RE-HIDE-7: a right-edge Hide rests closed like Island; only top-center Hide keeps the Ask bar mounted.
    expect(app).toMatch(
      /const keepAskMounted = overlayKeepsAskMounted\(rightEdgePresentation, overlayRestsHidden\(overlayLayout\)\)/
    )
    expect(app).toMatch(/overlayShowPeek\(overlayIdle, overlaySurfaceRevealed, overlaySpring, keepAskMounted\)/)
    expect(app).toMatch(
      /const revealOverlay = useCallback\(\(\) => \{[\s\S]*?reduceRightEdgeDismissalLock\(rightEdgeDismissalLockRef\.current,\s*\{\s*type:\s*'explicit-reveal'\s*\}[\s\S]*?setRightEdgeDockDismissed\(false\)/
    )
  })

  it('does not hand off to Intelligence while a screen capture is still active', () => {
    expect(sidecar).toMatch(/if \(!onOpenIntelligence \|\| capturing \|\| intelligence\.status === 'opening'\) return/)
    expect(sidecar).toMatch(/disabled=\{intelligence\.status === 'opening' \|\| capturing\}/)
    expect(app).toMatch(
      /const openIntelligenceDashboard = useCallback\(async[\s\S]*?if \(capturing \|\| capturingRef\.current\)\s*return \{\s*ok:\s*false,\s*error:\s*'Wait for screen capture to finish before opening Mantu Intelligence\.'\s*\}/
    )
  })
})

// RE-K01 (M2-0202 S2): RightEdgeSidecar and Bar in Chromium, with page.keyboard and page.mouse.
// An IME keydown is a KeyboardEvent carrying isComposing or keyCode 229, which is what Chromium sends.
const K01_HARNESS_ID = '\0right-edge-k01-harness'
const k01Module = (path: string): string => JSON.stringify(join(__dirname, path).replace(/\\/g, '/'))
const K01_HARNESS = `
import { createElement } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { RightEdgeSidecar } from ${k01Module('RightEdgeSidecar')}
import { Bar } from ${k01Module('Bar')}
import ${k01Module('../styles/right-edge-sidecar.css')}

const log = { submits: 0, barSubmits: 0, closes: 0, activity: 0, composing: [] }
let state = { open: false, focusSignal: 0 }
const dock = createRoot(document.getElementById('dock'))
const composer = () => document.querySelector('#dock textarea')
const renderDock = () => flushSync(() => dock.render(createElement(RightEdgeSidecar, {
  open: state.open,
  focusSignal: state.focusSignal,
  onOpen: () => { state = { ...state, open: true }; renderDock() },
  onClose: () => { log.closes += 1 },
  value: '',
  onChange: () => {},
  onSubmit: () => { log.submits += 1 },
  onComposerActivity: () => { log.activity += 1 },
  onComposingChange: (on) => { log.composing.push(on) }
})))
renderDock()
const noop = () => {}
flushSync(() => createRoot(document.getElementById('bar')).render(createElement(Bar, {
  value: 'Draft', onChange: noop, onSubmit: () => { log.barSubmits += 1 }, onStop: noop, busy: false, listening: false,
  onToggleListen: noop, paused: false, onTogglePause: noop, onCapture: noop, capturing: false, onSettings: noop,
  onHistory: noop, onMinimize: noop, stealth: true, onToggleStealth: noop, startedAt: 0, panelOpen: false,
  onTogglePanel: noop, canTogglePanel: false, focusSignal: 0, mode: 'general', onSetMode: noop
})))
window.__k01 = {
  log,
  // Renders the patch and reports focus in the same task: a focus deferred to a later frame reads false here.
  set: (patch) => { state = { ...state, ...patch }; renderDock(); return document.activeElement === composer() },
  composerFocused: () => document.activeElement === composer(),
  blur: () => document.activeElement?.blur(),
  imeKey: (selector, key, kind) => {
    const target = document.querySelector(selector)
    target.focus()
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, isComposing: kind === 'composing' })
    if (kind === '229') Object.defineProperty(event, 'keyCode', { get: () => 229 })
    target.dispatchEvent(event)
  },
  composition: (type) => composer().dispatchEvent(new CompositionEvent(type, { bubbles: true, data: 'か' }))
}
`

async function bundleK01Harness(): Promise<{ js: string; css: string }> {
  const rendererSrc = join(__dirname, '..')
  const output = (await build({
    root: join(rendererSrc, '..'),
    configFile: false,
    logLevel: 'silent',
    define: { __METIS_FEEDBACK_EMAIL__: '""', __METIS_QA_IDENTITY__: 'false' },
    worker: { format: 'es' }, // as in electron.vite.config.ts; the code highlighter runs in a worker
    resolve: {
      alias: {
        '@': rendererSrc,
        '@shared': join(rendererSrc, '../../shared'),
        '@settings-tabs': join(rendererSrc, 'features/settings/settings-tabs-lazy.tsx')
      }
    },
    plugins: [
      react(),
      {
        name: 'right-edge-k01-harness',
        resolveId: (id: string) => (id === K01_HARNESS_ID ? id : null),
        load: (id: string) => (id === K01_HARNESS_ID ? K01_HARNESS : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rollupOptions: { input: K01_HARNESS_ID, output: { format: 'iife', inlineDynamicImports: true } }
    }
  })) as Rollup.RollupOutput | Rollup.RollupOutput[]
  const files = (Array.isArray(output) ? output : [output]).flatMap((result) => result.output)
  return {
    js: files
      .filter((file): file is Rollup.OutputChunk => file.type === 'chunk')
      .map((chunk) => chunk.code)
      .join('\n'),
    css: files
      .filter((file): file is Rollup.OutputAsset => file.type === 'asset' && file.fileName.endsWith('.css'))
      .map((asset) => String(asset.source))
      .join('\n')
  }
}
type K01Log = { submits: number; barSubmits: number; closes: number; activity: number; composing: boolean[] }
type K01 = {
  log: K01Log
  set(patch: { open?: boolean; focusSignal?: number }): boolean
  composerFocused(): boolean
  blur(): void
  imeKey(selector: string, key: string, kind: 'composing' | '229'): void
  composition(type: 'compositionstart' | 'compositionend'): void
}
describe('RE-K01: right-edge keyboard and IME in Chromium (D4, D10, D11)', () => {
  let browser: Browser
  let page: Page
  /** Renders the patch; true when the composer holds focus in the same task. */
  const setDock = (patch: { open?: boolean; focusSignal?: number }): Promise<boolean> =>
    page.evaluate((p) => (window as unknown as { __k01: K01 }).__k01.set(p), patch)
  const composerFocused = (): Promise<boolean> =>
    page.evaluate(() => (window as unknown as { __k01: K01 }).__k01.composerFocused())
  const blur = (): Promise<void> => page.evaluate(() => (window as unknown as { __k01: K01 }).__k01.blur())
  const log = (): Promise<K01Log> => page.evaluate(() => (window as unknown as { __k01: K01 }).__k01.log)
  const imeKey = (selector: string, key: string, kind: 'composing' | '229'): Promise<void> =>
    page.evaluate(
      ([s, k, c]) => (window as unknown as { __k01: K01 }).__k01.imeKey(s, k, c as 'composing' | '229'),
      [selector, key, kind]
    )
  beforeAll(async () => {
    const { js, css } = await bundleK01Harness()
    const { launchChromium } = await import('../../../test-helpers/launch-chromium')
    browser = await launchChromium()
    page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
    await page.setContent(
      `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body>` +
        '<div id="dock" style="position:relative;width:360px;height:560px"></div><div id="bar" style="width:880px"></div></body></html>'
    )
    await page.addScriptTag({ content: `window.toto = {};\n${js}` })
    await page.waitForSelector('#dock [data-re-surface]')
  }, 120_000)
  afterAll(() => import('../../../test-helpers/launch-chromium').then((m) => m.closeChromium(browser)))
  it('D4: a hover reveal never moves focus to the composer', async () => {
    await setDock({ open: false })
    await blur()
    expect(await setDock({ open: true })).toBe(false)
    expect(await page.locator('#dock [data-re-surface]').getAttribute('data-re-surface')).toBe('island')
  })
  it('D4: an explicit open focuses the composer in the same commit, with no animation frame in between', async () => {
    await setDock({ open: false })
    expect(await page.locator('#dock [data-re-surface]').getAttribute('data-re-surface')).toBe('rest')
    await blur()
    // The summon arrives while parked: the drawer is hidden, so nothing focuses yet.
    expect(await setDock({ focusSignal: 1 })).toBe(false)
    // The reveal commit focuses synchronously.
    expect(await setDock({ open: true })).toBe(true)
    // A summon of an already-open dock hands the caret back.
    await blur()
    expect(await setDock({ focusSignal: 2 })).toBe(true)
  })
  it('D4: a click on the parked rail tab is an explicit open and focuses the composer', async () => {
    await setDock({ open: false })
    await blur()
    await page.getByRole('button', { name: 'Open Métis' }).click()
    expect(await composerFocused()).toBe(true)
  })
  it('D10: Enter submits only outside a composition, in the dock and in the Bar', async () => {
    await setDock({ open: true })
    for (const selector of ['#dock textarea', '#bar input']) {
      await imeKey(selector, 'Enter', 'composing')
      await imeKey(selector, 'Enter', '229')
    }
    expect(await log()).toMatchObject({ submits: 0, barSubmits: 0 })
    await page.locator('#dock textarea').focus()
    await page.keyboard.press('Enter')
    await page.locator('#bar input').focus()
    await page.keyboard.press('Enter')
    expect(await log()).toMatchObject({ submits: 1, barSubmits: 1 })
  })
  it('D11: Escape during a composition stays with the IME; Escape outside one hides the dock', async () => {
    await setDock({ open: true })
    await imeKey('#dock textarea', 'Escape', 'composing')
    await imeKey('#dock textarea', 'Escape', '229')
    expect((await log()).closes).toBe(0)
    await page.locator('#dock textarea').focus()
    await page.keyboard.press('Escape')
    expect((await log()).closes).toBe(1)
  })
  it('the composer reports the typing and ime pin sources: a pointerdown, a keystroke and a composition', async () => {
    await setDock({ open: true })
    const before = (await log()).activity
    await page.locator('#dock textarea').click()
    const afterClick = (await log()).activity
    expect(afterClick).toBe(before + 1)
    await page.keyboard.press('a')
    expect((await log()).activity).toBe(afterClick + 1)
    await page.evaluate(() => {
      const k01 = (window as unknown as { __k01: K01 }).__k01
      k01.composition('compositionstart')
      k01.composition('compositionend')
    })
    expect((await log()).composing).toEqual([true, false])
  })
})
