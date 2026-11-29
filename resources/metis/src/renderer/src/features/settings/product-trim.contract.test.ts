import { createElement, type JSX } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { EvalMetrics } from '@shared/ipc'
import { readModuleSource } from '../../../../test-helpers/module-source'
import * as diagnostics from './DiagnosticsSection'
import * as permissions from './PermissionsSection'

function readAppSurface(): string {
  const parts = ['AppGates', 'useOverlayChrome', 'useGlobalHotkeys', 'BarContainer']
  return parts
    .map((name) => readModuleSource(__dirname, `../../features/bar/${name}`).text)
    .concat(readModuleSource(__dirname, '../../App').text)
    .join('\n')
    .replace(/\r\n/g, '\n')
}

type UsageView = (props: { metrics: EvalMetrics }) => JSX.Element

function metrics(byProvider: Record<string, number>): EvalMetrics {
  return {
    answers: 4,
    ttftP50Ms: 120,
    ttftP95Ms: 400,
    answerP50Ms: 800,
    answerP95Ms: 1400,
    acceptance: { up: 3, down: 1, rate: 0.75 },
    failures: 0,
    fallbacks: 0,
    tokensIn: 1200,
    tokensOut: 340,
    byProvider,
    brainConsolidationPasses: 0
  }
}

function usageView(): UsageView {
  const view = (diagnostics as { UsageMetricsView?: UsageView }).UsageMetricsView
  if (typeof view !== 'function') throw new TypeError('UsageMetricsView is not a function')
  return view
}

describe('About keeps usage stats and drops the responsiveness block', () => {
  it('does not mount the responsiveness panel or its first-partial-through-queue-depth rows', () => {
    const section = readModuleSource(__dirname, './DiagnosticsSection').text
    expect(section).not.toMatch(/ResponsivenessPanel/)
    expect(section).not.toMatch(/First partial transcript/)
    expect(section).not.toMatch(/Queue depth peak/)
  })

  it('does not keep the removed responsiveness panel module', () => {
    expect(() => readModuleSource(__dirname, './ResponsivenessPanel')).toThrow(/did not resolve/)
  })

  it('keeps tokens, answers, dust and the provider id name', () => {
    const html = renderToStaticMarkup(createElement(usageView(), { metrics: metrics({ dust: 2, udi: 1 }) }))
    expect(html).toContain('Answers')
    expect(html).toContain('Tokens in')
    expect(html).toContain('Tokens out')
    expect(html).toContain('dust')
    expect(html).toContain('udi')
    expect(html).not.toContain('First partial transcript')
    expect(html).not.toContain('Queue depth peak')
  })
})

describe('usage cards stay cheap', () => {
  it('renders a wide provider map, including dust and udi, without a noticeable stall', () => {
    const byProvider: Record<string, number> = { dust: 2, udi: 1 }
    for (let i = 0; i < 400; i++) byProvider[`provider-${i}`] = 1
    const start = performance.now()
    const html = renderToStaticMarkup(createElement(usageView(), { metrics: metrics(byProvider) }))
    expect(performance.now() - start).toBeLessThan(200)
    expect(html).toContain('dust')
    expect(html).toContain('udi')
  })
})

describe('Privacy drops Your data and the task browser', () => {
  it('leaves background observation and no always-open Your data or task browser section', () => {
    const sections = readModuleSource(__dirname, './PrivacyObservationSections').text
    expect(sections).toContain('<AmbientObservationSection />')
    expect(sections).not.toMatch(/DataDisclosureSection/)
    expect(sections).not.toMatch(/Your data/)
    expect(sections).not.toMatch(/TaskBrowserSection/)
  })
})

describe('Desk Tap Control is not mounted', () => {
  it('the overlay and Audio settings no longer start the control', () => {
    const app = readAppSurface()
    const root = readModuleSource(__dirname, './SettingsRoot').text
    const audio = readModuleSource(__dirname, './AudioTab').text
    expect(app).not.toMatch(/useTapControl/)
    expect(app).not.toMatch(/Desk Tap Control/)
    expect(root).not.toMatch(/TapControlCard/)
    expect(audio).not.toMatch(/TapControlCard/)
    expect(audio).not.toMatch(/Desk Tap Control/)
  })
})

describe('the task browser is not registered from Settings', () => {
  it('stops handing Settings a task-browser IPC runtime', () => {
    const runtime = readModuleSource(__dirname, '../../../../main/voice/command-confirm-runtime').text
    expect(runtime).toMatch(/releaseAllTaskBrowserWindows\(\)/)
    expect(runtime).not.toMatch(/taskBrowser:/)
  })
})

describe('Permissions grant access with one or two buttons', () => {
  it('the settings section is not a per-permission manual list', () => {
    const src = readModuleSource(__dirname, './PermissionsSection').text
    const body = src.slice(src.indexOf('export function PermissionsSection'))
    expect(body).toMatch(/<CaptureRightsPanel/)
    expect(body).not.toMatch(/<PermissionRow/)
    expect(body).not.toMatch(/<ScreenPermissionRow/)
    expect(body).toMatch(/Check screen capture/)
  })

  it('covers the grant combinations without a Mac', () => {
    const plan = (permissions as { permissionGrantPlan?: (input: Record<string, unknown>) => { buttons: string[] } })
      .permissionGrantPlan
    if (typeof plan !== 'function') throw new TypeError('permissionGrantPlan is not a function')
    expect(plan({ microphone: 'not-determined', screen: 'not-determined' }).buttons).toEqual(['allow'])
    expect(plan({ microphone: 'granted', screen: 'granted' }).buttons).toEqual([])
    expect(plan({ microphone: 'denied', screen: 'denied' }).buttons).toEqual(['open-settings'])
    expect(plan({ microphone: 'granted', screen: 'granted', needsRestart: true }).buttons).toEqual(['relaunch'])
    expect(plan({ microphone: 'granted', screen: 'denied', screenAction: 'repair' }).buttons).toEqual(['repair'])
    expect(plan({ microphone: 'not-determined', screen: 'denied' }).buttons).toEqual(['allow', 'open-settings'])
    expect(plan({ microphone: 'unknown', screen: 'granted', windows: true }).buttons).toEqual(['allow'])
  })
})

describe('settings pass 1 pinned copy', () => {
  it('names the CLI card AI from your CLI (the old title described a developer surface)', () => {
    const ai = readModuleSource(__dirname, './AiSection').text
    expect(ai).toContain('title="AI from your CLI"')
    expect(ai).not.toContain('title="CLI Integration"')
  })

  it('does not render a Settings license section', () => {
    const settings = readModuleSource(__dirname, './SettingsRoot').text
    expect(settings).not.toContain('LicenseSection')
    expect(settings).not.toContain('deployed a license server')
    expect(settings).not.toContain('locks this device out')
  })

  it('states the mythology behind the name and drops wise timing', () => {
    const about = readModuleSource(__dirname, './AboutTab').text
    expect(about).not.toContain('Greek goddess')
    expect(about).not.toContain('wise timing')
    expect(about).toContain('Titaness of wisdom and deep counsel')
    expect(about).toContain('daughter of Oceanus and Tethys')
    expect(about).toContain('wise counsel')
    expect(about).toContain('cunning intelligence')
    expect(about).toContain("Zeus's first wife")
    expect(about).toContain('mother of Athena')
    expect(about).toContain('quiet adviser')
  })
})
