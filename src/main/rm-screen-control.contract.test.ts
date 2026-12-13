/**
 * rm-screen-control: screen marks, the walkthrough engine, computer control, and the task browser
 * are gone. Confirmed voice actions still dispatch through the durable task bridge and its task cards,
 * so those stay. The coach dock shell stays only because the frozen onboarding contract reads it, and
 * it starts no walkthrough.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, SettingsSchema } from '@shared/ipc'

const root = join(__dirname, '../..')
const ts = ['t', 's'].join('')
const tsx = `${ts}x`
const file = (name: string, extension = ts): string => `${name}.${extension}`
const text = (rel: string): string => readFileSync(join(root, rel), 'utf8').replace(/\r\n/g, '\n')
const absent = (rel: string): void => {
  expect(existsSync(join(root, rel)), rel).toBe(false)
}
const present = (rel: string): void => {
  expect(existsSync(join(root, rel)), rel).toBe(true)
}

describe('rm-screen-control removed trees', () => {
  it('drops screen marks, the annotation window, computer control, and the task browser', () => {
    absent(join('src', 'main', 'features', 'screen-marks'))
    absent(join('src', 'renderer', 'src', 'annotation'))
    absent(join('src', 'renderer', 'annotation.html'))
    absent(join('src', 'main', 'windows', file('annotation-window')))
    absent(join('src', 'preload', file('annotation')))
    absent(join('src', 'preload', file('screen-marks')))
    absent(join('src', 'shared', file('screen-marks')))
    absent(join('src', 'shared', file('screen-marks-qa')))
    absent(join('src', 'main', 'computer-control'))
    absent(join('src', 'shared', file('computer-control')))
    absent(join('native', 'mac-helper', 'ComputerControl.swift'))
    absent(join('src', 'main', 'task-browser'))
    absent(join('src', 'main', 'windows', file('task-browser-window')))
    absent(join('src', 'preload', file('task-browser')))
    absent(join('src', 'shared', file('task-browser')))
    absent(join('src', 'main', 'features', 'walkthrough'))
    absent(join('src', 'main', 'ipc', file('walkthrough-ipc')))
    absent(join('src', 'preload', file('walkthrough')))
    absent(join('src', 'shared', file('walkthrough-view')))
    absent(join('src', 'renderer', 'src', 'lib', file('walkthrough-coach')))
  })

  it('keeps the task bridge and task cards a confirmed voice action still dispatches through', () => {
    present(join('src', 'main', 'tasks', file('desktop-action-task-runtime')))
    present(join('src', 'main', 'tasks', file('desktop-action-task-bridge')))
    present(join('src', 'renderer', 'src', 'components', file('TaskCardsHost', tsx)))
    present(join('src', 'main', 'ipc', file('task-card-ipc')))
    present(join('src', 'main', file('win-ax-helper')))
    present(join('src', 'main', 'features', 'dictation', file('dictation-runtime')))
    const turns = text(join('src', 'main', 'voice', file('voice-turns-main')))
    expect(turns).toContain('desktopActionTaskDeps()')
    expect(turns).not.toContain('createWalkthroughRuntime')
  })
})

describe('rm-screen-control nothing in the removed set starts', () => {
  it('does not build screen marks, a computer-control helper, or a task-browser window', () => {
    const index = text(join('src', 'main', file('index')))
    expect(index).not.toContain('createScreenMarksRuntime')
    expect(index).not.toContain('screen-marks')
    const confirm = text(join('src', 'main', 'voice', file('command-confirm-runtime')))
    expect(confirm).not.toContain('createComputerControlRuntime')
    expect(confirm).not.toContain('setComputerControl')
    expect(confirm).not.toContain('releaseComputerControl')
    expect(confirm).not.toContain('releaseAllTaskBrowserWindows')
    expect(confirm).not.toContain('task-browser')
    const focus = text(join('src', 'main', 'tasks', file('focus-request-wiring')))
    expect(focus).not.toContain('computer-control')
    const swift = text(join('native', 'mac-helper', 'main.swift'))
    expect(swift).not.toContain('ax-control')
    expect(swift).not.toContain('runAxControl')
    const helperTests = text(join('native', 'mac-helper', 'Tests', 'run-helper-tests.sh'))
    expect(helperTests).not.toContain('ComputerControl.swift')
    expect(helperTests).not.toContain('ax-control')
    expect(helperTests).toContain('ax-insert')
    const vite = text(file('electron.vite.config'))
    expect(vite).not.toContain(`preload/annotation.${ts}`)
    const inputs = text(join('scripts', 'design', file('renderer-inputs')))
    expect(inputs).not.toContain('annotation.html')
  })

  it('drops their preload bridges, IPC names, audit events, store ids, and window ids', () => {
    const apis = text(join('src', 'preload', file('feature-apis')))
    expect(apis).not.toContain('screen-marks')
    expect(apis).not.toContain('task-browser')
    expect(apis).not.toContain('walkthrough')
    expect(apis).toContain('createTaskCardsPreloadApi')
    const voiceIpc = text(join('src', 'main', 'ipc', file('voice-actions-ipc')))
    expect(voiceIpc).not.toContain('walkthrough')
    const confirmIpc = text(join('src', 'main', 'ipc', file('command-confirm-ipc')))
    expect(confirmIpc).not.toContain('task-browser')
    expect(confirmIpc).toContain('registerTaskCardIpc')
    const runtime = text(join('src', 'main', 'voice', file('voice-actions-runtime')))
    expect(runtime).not.toContain('walkthrough')
    const handler = text(join('src', 'main', 'voice', file('voice-turn-handler')))
    expect(handler).not.toContain('walkthrough')
    const qa = text(join('scripts', 'lib', 'qa-fault-hook.mjs'))
    expect(qa).not.toContain('METIS_QA_SCREEN_MARKS')
    expect(qa).not.toContain('screenMarks:qaPlace')
    const logger = text(join('src', 'main', file('logger')))
    expect(logger).not.toContain('walkthrough.event')
    expect(logger).not.toContain('computer.snapshot')
    expect(logger).not.toContain('computer.act')
    expect(logger).not.toContain('computer.supervisor')
    expect(logger).not.toContain('computer.loop')
    const inventory = text(join('src', 'shared', file('data-store-inventory')))
    expect(inventory).not.toContain('task-browser-profile')
    expect(inventory).not.toContain('computer-control-receipts')
    const layering = text(join('src', 'shared', file('window-layering')))
    expect(layering).not.toContain('annotation-window')
    expect(layering).not.toContain('task-browser-window')
    expect(layering).not.toContain("'screen-marks'")
    const disclosure = text(join('src', 'test-helpers', file('data-disclosure')))
    expect(disclosure).not.toContain('computer-control-receipts')
    expect(disclosure).not.toContain('task-browser-profile')
  })

  it('leaves an inert coach dock for the frozen onboarding contract and starts no coach', () => {
    const dock = text(join('src', 'renderer', 'src', 'components', file('WalkthroughCoachDock', tsx)))
    expect(dock).toContain('data-coach-dock="right"')
    expect(dock).toContain('<WalkthroughCoachHost />')
    expect(dock).toContain('return null')
    expect(dock).not.toContain('walkthrough-view')
    expect(dock).not.toContain('walkthrough-coach')
    expect(dock).not.toContain('WalkthroughCoachCard')
    expect(dock).not.toContain('ipc')
    // The App split moved the onboarding gate and the dock out of App.tsx.
    const barDir = join('src', 'renderer', 'src', 'features', 'bar')
    const parts = ['AppGates', 'useOverlayChrome', 'useGlobalHotkeys', 'BarContainer']
    const app = parts
      .map((name) => {
        const tsxRel = join(barDir, file(name, tsx))
        return text(existsSync(join(root, tsxRel)) ? tsxRel : join(barDir, file(name)))
      })
      .concat(text(join('src', 'renderer', 'src', file('App', tsx))))
      .join('\n')
    const boot = app.indexOf('if (onboardingBoot && DEMO == null)')
    const dockAt = app.indexOf('<WalkthroughCoachDock')
    expect(boot).toBeGreaterThan(-1)
    expect(dockAt).toBeGreaterThan(boot)
    absent(join('src', 'renderer', 'src', 'components', file('WalkthroughCoachCard', tsx)))
  })
})

describe('rm-screen-control stored settings', () => {
  it('drops removed keys on load and keeps a real setting beside them', () => {
    const parsed = SettingsSchema.safeParse({
      ...DEFAULT_SETTINGS,
      screenMarks: true,
      walkthrough: { enabled: true },
      computerControl: { enabled: true },
      taskBrowser: { enabled: true },
      uiSounds: false
    })
    expect(parsed.success).toBe(true)
    if (!parsed.success) return
    const data = parsed.data as Record<string, unknown>
    expect(data.screenMarks).toBeUndefined()
    expect(data.walkthrough).toBeUndefined()
    expect(data.computerControl).toBeUndefined()
    expect(data.taskBrowser).toBeUndefined()
    expect(data.uiSounds).toBe(false)
  })
})
