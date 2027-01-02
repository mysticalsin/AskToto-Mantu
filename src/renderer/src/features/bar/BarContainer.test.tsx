import { describe, expect, it, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readModuleSource } from '../../../../test-helpers/module-source'
import { IDLE_SESSION } from '../../lib/meeting-session'
import { BarContainer, type BarContainerProps } from './BarContainer'

vi.mock('../../components/ControlPill', () => ({
  ControlPill: (props: { orbMood?: string }) =>
    React.createElement('div', { 'data-marker': 'control-pill', 'data-orb': props.orbMood })
}))
vi.mock('../../components/Bar', () => ({
  Bar: (props: { busy?: boolean; orbMood?: string }) =>
    React.createElement('div', { 'data-marker': 'bar', 'data-busy': String(props.busy), 'data-orb': props.orbMood })
}))
vi.mock('../../components/OverlayPeek', () => ({
  OverlayPeek: () => React.createElement('div', { 'data-marker': 'peek' })
}))
vi.mock('../../components/RightEdgeSidecar', () => ({
  RightEdgeSidecar: (props: { busy?: boolean; stoppable?: boolean }) =>
    React.createElement('div', {
      'data-marker': 'sidecar',
      'data-busy': String(props.busy),
      'data-stoppable': String(props.stoppable)
    })
}))
vi.mock('../../components/right-edge/RightEdgeReader', () => ({
  RightEdgeReader: ({ children }: { children?: React.ReactNode }) =>
    React.createElement('div', { 'data-marker': 'reader' }, children)
}))
vi.mock('../../components/ApiKeyPrompt', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../components/ApiKeyPrompt')>()),
  ApiKeyPrompt: () => React.createElement('div', { 'data-marker': 'api-key' })
}))
vi.mock('../../ui/PanelLoading', () => ({
  SettingsSheet: ({ children }: { children?: React.ReactNode }) =>
    React.createElement('div', { 'data-marker': 'settings-sheet' }, children),
  LazyPanel: ({ children }: { children?: React.ReactNode }) =>
    React.createElement('div', { 'data-marker': 'lazy-panel' }, children)
}))
vi.mock('../../components/Panel', () => ({
  Panel: ({ children }: { children?: React.ReactNode }) =>
    React.createElement('div', { 'data-marker': 'panel' }, children)
}))
vi.mock('../../components/voice/VoiceActionsLayer', () => ({
  VoiceActionsLayer: () => React.createElement('div', { 'data-marker': 'voice-actions' })
}))
vi.mock('../../components/OverlayToasts', () => ({
  OverlayToasts: () => React.createElement('div', { 'data-marker': 'toasts' }),
  consentListenProps: (listen: { phase?: string; admitted?: boolean; capturing?: boolean }, listening: boolean) => ({
    listening,
    admitting: listen.phase === 'admitting',
    admitted: listen.admitted === true,
    capturing: listen.capturing === true
  })
}))
vi.mock('../../components/live-coach/CoachEdgePublisher', () => ({
  CoachEdgePublisher: (props: { contentProtection?: boolean }) =>
    React.createElement('div', {
      'data-marker': 'coach',
      'data-content-protection': String(props.contentProtection)
    })
}))
vi.mock('../../components/WalkthroughCoachDock', () => ({
  WalkthroughCoachDock: () => null
}))
vi.mock('../../components/CommandProposalHost', () => ({
  CommandProposalHost: (props: { ownRow?: boolean }) =>
    React.createElement('div', { 'data-marker': 'notice', 'data-own-row': String(props.ownRow) })
}))
vi.mock('../../components/CloudSpeechConsentPrompt', () => ({
  CloudSpeechConsentPrompt: () => null
}))
vi.mock('../../ui/ConfirmSheet', () => ({
  ConfirmSheet: () => null
}))

const noop = (): void => {}

function props(over: Partial<BarContainerProps> = {}): BarContainerProps {
  return {
    overlayToasts: React.createElement('div', { 'data-marker': 'toasts' }),
    failoverNotice: null,
    controlPill: React.createElement('div', { 'data-marker': 'control-pill' }),
    bar: React.createElement('div', { 'data-marker': 'bar' }),
    quickActions: null,
    apiKeyNotice: null,
    minimized: false,
    windowDrag: {},
    onOverlayPointerEnter: noop,
    onOverlayPointerLeave: noop,
    view: 'answer',
    overlayPeeked: false,
    rightEdgeDockVisible: false,
    settings: { onboardingDone: true, providerReady: true, contentProtection: true, soundCues: true },
    showListeningChrome: false,
    navigationGuard: {},
    navigationGuardRequest: null,
    commandState: { proposalId: null },
    cloudConsentFlow: {},
    startListen: noop,
    coach: {},
    listen: { listening: false, paused: false, captureDegraded: null, lines: [] },
    meetingSessionRef: { current: IDLE_SESSION },
    patch: async (p) => p,
    showBarOrb: false,
    rightEdgePresentation: false,
    overlayLayout: 'bar',
    revealOverlay: noop,
    overlayIdle: false,
    overlaySpring: 'rest',
    overlaySurfaceRevealed: true,
    circleRestSpring: 'idle',
    setOverlaySpring: noop,
    overlayRevealedRef: { current: true },
    parkCurrentOverlayAfterHide: noop,
    setCircleRestSpring: noop,
    commitCircleRestMinimize: noop,
    rightEdgeReaderShown: false,
    closeRightEdgeDock: noop,
    focusSignal: 0,
    input: '',
    setInput: noop,
    submit: noop,
    onStop: noop,
    rightEdge: { noteComposerActivity: noop, setComposing: noop },
    capturing: false,
    barBody: null,
    meetingStartRef: { current: 0 },
    meetingPauseRef: { current: { pausedMs: 0, pausedAt: null } },
    toggleListen: noop,
    onTogglePause: noop,
    toggleTranscript: noop,
    collapsed: false,
    transcriptShown: false,
    capture: noop,
    openIntelligenceDashboard: noop,
    spotlightRef: noop,
    spotlightRefReady: false,
    onBarHistory: noop,
    liveError: null,
    onBarSettings: noop,
    openRightEdgeReader: noop,
    readerDetailErrors: [],
    rightEdgeCopy: {},
    rightEdgeReaderKind: null,
    readerTone: 'idle',
    leaveRightEdgeReader: noop,
    hideRightEdgeReader: noop,
    rightEdgeReaderScroll: { current: {} },
    rightEdgeReaderBody: null,
    showWideMeetingChrome: false,
    openMeetingError: null,
    setOpenMeetingError: noop,
    recapSaveError: null,
    setRecapSaveError: noop,
    openSettings: noop,
    isPanelBody: false,
    panelOpen: false,
    body: null,
    ...over
  } as BarContainerProps
}

function html(over: Partial<BarContainerProps> = {}): string {
  return renderToStaticMarkup(React.createElement(BarContainer, props(over)))
}

describe('BarContainer', () => {
  it('mounts the control pill instead of the bar while the circle is showing', () => {
    const markup = html({ showBarOrb: true, minimized: true })
    expect(markup).toContain('data-marker="control-pill"')
    expect(markup).not.toContain('data-marker="bar"')
    expect(markup).toContain('data-marker="toasts"')
    expect(markup).toContain('data-marker="voice-actions"')
  })

  it('mounts the right-edge sidecar instead of the bar when the dock is the surface', () => {
    const markup = html({ rightEdgeDockVisible: true, rightEdgePresentation: true, showBarOrb: false })
    expect(markup).toContain('data-marker="sidecar"')
    expect(markup).not.toContain('data-marker="bar"')
    expect(markup).toContain('data-marker="voice-actions"')
  })

  it('mounts the bar on the top edge and keeps toasts plus voice actions', () => {
    const markup = html({ showBarOrb: false, rightEdgeDockVisible: false, overlayPeeked: false })
    expect(markup).toContain('data-marker="bar"')
    expect(markup).not.toContain('data-marker="sidecar"')
    expect(markup).not.toContain('data-marker="control-pill"')
    expect(markup).toContain('data-marker="toasts"')
    expect(markup).toContain('data-marker="voice-actions"')
  })

  it('makes room for a question, so the window that hugs a short bar does not cut it', () => {
    expect(html()).not.toContain('min-h-52')
    const request = { id: 1, kind: 'confirm', saveLabel: 'Accept', cancelLabel: 'Cancel' } as const
    expect(html({ navigationGuardRequest: request as BarContainerProps['navigationGuardRequest'] })).toContain(
      'min-h-52'
    )
  })

  it('offers Stop for a summary on the page that shows it, and only thinks while one runs on elsewhere', () => {
    const dock = { rightEdgeDockVisible: true, rightEdgePresentation: true }
    const circle = { showBarOrb: true, minimized: true, controlPill: undefined }
    const shown = { summaryWriting: true, summaryStoppable: true }
    expect(html(shown)).toContain('data-busy="true" data-orb="thinking"')
    // The dock keeps its field open, so a question can still be typed.
    expect(html({ ...dock, ...shown })).toContain('data-busy="false" data-stoppable="true"')
    const elsewhere = { summaryWriting: true, summaryStoppable: false }
    expect(html(elsewhere)).toContain('data-busy="false" data-orb="thinking"')
    expect(html({ ...dock, ...elsewhere })).toContain('data-busy="false" data-stoppable="false"')
    expect(html({ ...circle, ...elsewhere })).toContain('data-orb="thinking"')
    expect(html()).toContain('data-busy="false" data-orb="idle"')
  })

  it('gives the one-line notice a row of its own under the full bar only, so it covers no button there', () => {
    const bar = { showBarOrb: false, rightEdgeDockVisible: false, overlayPeeked: false }
    expect(html(bar)).toContain('data-own-row="true"')
    expect(html({ showBarOrb: true, minimized: true })).toContain('data-own-row="false"')
    expect(html({ rightEdgeDockVisible: true, rightEdgePresentation: true })).toContain('data-own-row="false"')
    expect(html({ ...bar, view: 'settings' })).toContain('data-own-row="false"')
  })

  it('publishes the coach edge as visible until hide-from-share is explicitly on', () => {
    // A partial snapshot still has to skip the API-key branch; only the protection flag is under test.
    const arrived = { onboardingDone: true, providerReady: true, soundCues: true }
    const missingSettings = html({ settings: null })
    expect(missingSettings).toContain('data-content-protection="false"')
    const missingFlag = html({ settings: arrived })
    expect(missingFlag).toContain('data-content-protection="false"')
    const nullFlag = html({ settings: { ...arrived, contentProtection: null } })
    expect(nullFlag).toContain('data-content-protection="false"')
    const off = html({ settings: { ...arrived, contentProtection: false } })
    expect(off).toContain('data-content-protection="false"')
    const on = html({ settings: { ...arrived, contentProtection: true } })
    expect(on).toContain('data-content-protection="true"')
    expect(on).not.toContain('data-content-protection="false"')
  })

  it('mounts an API key notice when the shell is given one', () => {
    const withKey = html({
      apiKeyNotice: React.createElement('div', { 'data-marker': 'api-key' })
    })
    expect(withKey).toContain('data-marker="api-key"')
    const without = html({ apiKeyNotice: null })
    expect(without).not.toContain('data-marker="api-key"')
  })

  it('wraps settings in the settings sheet and other panels in Panel', () => {
    const settings = html({
      isPanelBody: true,
      panelOpen: true,
      view: 'settings',
      minimized: false,
      body: React.createElement('div', { 'data-marker': 'body' })
    })
    expect(settings).toContain('data-marker="settings-sheet"')
    expect(settings).not.toContain('data-marker="panel"')
    const history = html({
      isPanelBody: true,
      panelOpen: true,
      view: 'history',
      minimized: false,
      body: React.createElement('div', { 'data-marker': 'body' })
    })
    expect(history).toContain('data-marker="panel"')
    expect(history).not.toContain('data-marker="settings-sheet"')
  })
})

describe('bar shell keeps the head overlay contract', () => {
  const source = readModuleSource(__dirname, './BarContainer').text

  it('feeds listen admission into the toast instead of a listening flag alone', () => {
    expect(source).toContain('{...consentListenProps(listen, showListeningChrome)}')
  })

  it('does not put New meeting back on the bar', () => {
    expect(source).not.toMatch(/\bonNewMeeting\b/)
  })
})
