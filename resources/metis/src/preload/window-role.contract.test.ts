import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { gateMainOnlyApis, shouldSendActivationCancel, windowRoleFromUrl } from './window-role'

const MAIN = 'file:///app/renderer/index.html'
const ONBOARDING = 'file:///app/renderer/index.html?exclusiveOnboarding=1'

describe('windowRoleFromUrl (IPC-01)', () => {
  it('calls the exclusive onboarding page onboarding, everything else main', () => {
    expect(windowRoleFromUrl(ONBOARDING)).toBe('onboarding')
    expect(windowRoleFromUrl(MAIN)).toBe('main')
    expect(windowRoleFromUrl('http://localhost:5173/?exclusiveOnboarding=1')).toBe('onboarding')
    expect(windowRoleFromUrl('')).toBe('main')
    expect(windowRoleFromUrl(undefined)).toBe('main')
    expect(windowRoleFromUrl('not a url')).toBe('main')
  })
})

describe('gateMainOnlyApis (IPC-01)', () => {
  const conversations = { open: vi.fn(async () => ({ ok: true })), list: vi.fn(async () => ({ ok: true })) }
  it('leaves the main role untouched', () => {
    const api = { conversations, other: 1 }
    expect(gateMainOnlyApis('main', api)).toBe(api)
  })
  it('replaces the conversations bridge on onboarding with refusals that never reach main', async () => {
    const gated = gateMainOnlyApis('onboarding', { conversations, other: 1 })
    expect(gated.other).toBe(1)
    expect(await gated.conversations.open('sys-general')).toEqual({ ok: false, reason: 'unavailable' })
    expect(await gated.conversations.list()).toEqual({ ok: false, reason: 'unavailable' })
    expect(conversations.open).not.toHaveBeenCalled()
    expect(conversations.list).not.toHaveBeenCalled()
  })
})

describe('shouldSendActivationCancel (IPC-01)', () => {
  it('cancels only for the main role and only when a grant observation is pending', () => {
    expect(shouldSendActivationCancel('main', true)).toBe(true)
    expect(shouldSendActivationCancel('main', false)).toBe(false)
    expect(shouldSendActivationCancel('onboarding', true)).toBe(false)
  })
})

describe('preload index wiring (IPC-01)', () => {
  const source = readFileSync(join(__dirname, 'index.ts'), 'utf8')
  it('routes the api through the role gate and never cancels unconditionally', () => {
    expect(source).toMatch(/gateMainOnlyApis\(/)
    expect(source).toMatch(/shouldSendActivationCancel\(/)
    expect(source).not.toMatch(/if \(!markedStart\) \{\s*observedMeetingStartActivation = null\s*void ipcRenderer/)
    expect(source).not.toMatch(/if \(!markedCommandMic\) \{\s*observedCommandMicActivation = null\s*void ipcRenderer/)
  })
})
