import { CONVERSATION_IPC } from '../shared/conversation/conversation-session'
import { IPC } from '../shared/ipc'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createActivationDrop, gateMainOnlyApis, windowRoleFromUrl } from '../shared/window-role'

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
  const conversations = {
    open: vi.fn(async (_assistantId: string) => ({ ok: true })),
    list: vi.fn(async () => ({ ok: true }))
  }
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

describe('createActivationDrop (IPC-01)', () => {
  const run = (role: 'main' | 'onboarding', pending: Promise<boolean> | null) => {
    const invoke = vi.fn(async (_channel: string) => true)
    const result = createActivationDrop({ invoke }, role)(pending, 'meeting')
    return { invoke, result }
  }
  it('cancels only for the main role and only when a grant observation is pending', () => {
    const main = run('main', Promise.resolve(true))
    expect(main.invoke).toHaveBeenCalledWith(IPC.meetingStartActivationCancel)
    expect(main.result).toBeNull()
    expect(run('main', null).invoke).not.toHaveBeenCalled()
    const onboarding = run('onboarding', Promise.resolve(true))
    expect(onboarding.invoke).not.toHaveBeenCalled()
    expect(onboarding.result).toBeNull()
  })
})

describe('conversation start activation cancel (U4b2)', () => {
  const drop = (role: 'main' | 'onboarding', pending: Promise<boolean> | null) => {
    const invoke = vi.fn(async (_channel: string) => true)
    createActivationDrop({ invoke }, role)(pending, 'conversation')
    return invoke
  }
  it('uses the conversation cancel channel, main role only, only while a grant is pending', () => {
    expect(drop('main', Promise.resolve(true))).toHaveBeenCalledWith(CONVERSATION_IPC.startActivationCancel)
    expect(drop('main', null)).not.toHaveBeenCalled()
    expect(drop('onboarding', Promise.resolve(true))).not.toHaveBeenCalled()
  })
  it('conversation.ts no longer cancels unconditionally', () => {
    const source = readFileSync(join(__dirname, 'conversation.ts'), 'utf8')
    expect(source).toMatch(/createActivationDrop\(/)
    expect(source).not.toMatch(/void ipc\.invoke\(CONVERSATION_IPC\.startActivationCancel\)/)
  })
})

describe('preload index wiring (IPC-01)', () => {
  const source = readFileSync(join(__dirname, 'index.ts'), 'utf8')
  it('routes the api through the role gate and never cancels unconditionally', () => {
    expect(source).toMatch(/gateMainOnlyApis\(/)
    expect(source).toMatch(/dropActivation\(observedMeetingStartActivation/)
    expect(source).toMatch(/dropActivation\(observedCommandMicActivation/)
    expect(source).not.toMatch(/if \(!markedStart\) \{\s*observedMeetingStartActivation = null\s*void ipcRenderer/)
    expect(source).not.toMatch(/if \(!markedCommandMic\) \{\s*observedCommandMicActivation = null\s*void ipcRenderer/)
  })
})
