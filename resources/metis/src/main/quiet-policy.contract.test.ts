import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../test-helpers/module-source'

const source = (fromDir: string, specifier: string): string => readModuleSource(fromDir, specifier).text

const mainIndex = source('src/main', './index')
const updater = source('src/main', './updater')
const notification = source('src/main', './quiet-output')
const settingsIpc = source('src/main/ipc', './settings-system-ipc')
const askTurns = source('src/main/features/session-context', './ask-turn')
const overlayToasts = source('src/renderer/src/components', './OverlayToasts')
const askController = source('src/renderer/src', './features/answer/useAskController')
const audioSettings = source('src/renderer/src/features/settings', './AudioTab')

describe('G68 unsolicited output wiring', () => {
  it('routes all native notification producers through the quiet output gate', () => {
    // One producer: src/main/quiet-output.ts builds every native Notification, behind submitQuietOutput.
    expect(notification).toMatch(/submitQuietOutput\(\s*'toast'/)
    expect(notification.match(/new\s+Notification\s*\(/g)).toHaveLength(1)
    // MQA-275: the sanctioned notification module is a system toast only and never takes window focus.
    expect(notification).toContain('notification.show()')
    expect(notification).not.toMatch(/\b(?:win|w|window|mainWindow)\??\.(?:show|focus|showInactive)\(\)/)
    expect(notification).not.toMatch(/BrowserWindow/)
    for (const sourceText of [mainIndex, updater]) {
      expect(sourceText).not.toMatch(/new\s+Notification\s*\(/)
      expect(sourceText).toMatch(/(showQuietNotification|notifyImportComplete)\(/)
    }
    // The only owner-requested notification is the confirmation after the owner connects Dust.
    expect(mainIndex.match(/directRequest: true/g)).toHaveLength(1)
    expect(mainIndex).toMatch(/Dust connected[^}]*directRequest: true/)
    expect(settingsIpc).toContain('QUIET_IPC.outputOffer')
  })

  it('classifies each unsolicited overlay toast and keeps owner-triggered toasts separate', () => {
    expect(overlayToasts).toContain('QUIET_TOAST_COMPONENTS')
    expect(overlayToasts).toContain('DIRECT_TOAST_COMPONENTS')
    expect(overlayToasts).toContain('quietOutputOffer')
    const rendered = [...overlayToasts.matchAll(/^\s*<([A-Z][A-Za-z0-9]+)/gm)].map((match) => match[1])
    const inventory = (name: string): string[] => {
      const start = overlayToasts.indexOf(`export const ${name} =`)
      const end = overlayToasts.indexOf('as const', start)
      return [...overlayToasts.slice(start, end).matchAll(/'([^']+)'/g)].map((match) => match[1])
    }
    const quiet = inventory('QUIET_TOAST_COMPONENTS')
    const direct = inventory('DIRECT_TOAST_COMPONENTS')
    expect(new Set(rendered)).toEqual(new Set([...quiet, ...direct]))
  })

  it('marks ambient suggestion and wrap-up requests for the main ask-turn gate', () => {
    expect(askController).toContain("outputIntent: 'ambient'")
    expect(askTurns).toContain('outputIntent')
    expect(askTurns).toContain('quietAction')
  })

  it('exposes one quiet setting with the agreed copy and all three choices', () => {
    expect(audioSettings).toContain('Stay quiet during calls and screen sharing')
    expect(audioSettings).toContain('This computer cannot tell when a screen is being shared')
    for (const value of ['off', 'calls-and-screen-sharing', 'always'])
      expect(audioSettings).toContain(`value="${value}"`)
  })

  it('rebuilds a deferred reminder from its stored title, body and click', () => {
    const policy = source('src/main', './quiet-policy')
    const output = source('src/main', './quiet-output')
    expect(policy).toContain('export function timeCriticalNoticeAction')
    expect(policy).toContain('function reportedQuietHold')
    expect(policy.match(/reportedQuietHold\(input\) \? 'defer' : 'allow'/g)).toHaveLength(2)
    expect(policy).toMatch(/return screenShare\.state !== 'not-sharing'/)
    expect(output).toContain('timeCriticalNoticeAction')
    expect(output).toContain('heldNotices')
    expect(output).toContain('title: notice.title')
    expect(output).toContain('body: notice.body')
    expect(output).toContain('notice.onClick')
    expect(output).toContain('ownerNotice === true')
    expect(output).toContain('ownerNotice === false')
    expect(output).toContain("typeof options.onClick === 'function'")
    expect(output).toMatch(/submitQuietOutput\(\s*'toast'/)
    expect(output.match(/new\s+Notification\s*\(/g)).toHaveLength(1)
    expect(output).not.toMatch(/process\.platform/)
    expect(output).not.toMatch(/console\.(?:log|info|debug|warn|error)/)
    expect(mainIndex).toMatch(/showQuietNotification\(\{ title, body, onClick:/)
    expect(mainIndex).not.toContain('ownerNotice')
  })
})
