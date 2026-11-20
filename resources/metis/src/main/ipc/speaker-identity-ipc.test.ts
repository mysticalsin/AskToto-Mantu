import { describe, expect, it, vi } from 'vitest'
import { SPEAKER_IDENTITY_IPC } from '@shared/speaker-identity-ipc'
import type { SpeakerIdentityService } from '../features/speaker-identity/service'
import { registerSpeakerIdentityIpc } from './speaker-identity-ipc'

type Handler = (event: unknown, raw?: unknown) => Promise<unknown>

function register(over: { requireAuth?: () => boolean; assertMainWindow?: () => void } = {}) {
  const handlers = new Map<string, Handler>()
  const service: SpeakerIdentityService = {
    rename: vi.fn(async () => ({ ok: true as const, renamedLines: 2, remembered: false })),
    thisIsMe: vi.fn(async () => ({ ok: true as const, relabel: { 'Speaker 2': 'You' } })),
    notMe: vi.fn(async () => ({ ok: true as const, relabel: { '': 'Speaker 2' } })),
    suggestions: vi.fn(async () => ({ source: 'calendar' as const, names: ['Jane Doe'] })),
    profiles: vi.fn(async () => ({ ok: true as const, profiles: [{ name: 'Jane Doe', samples: 3 }] })),
    deleteProfile: vi.fn(async () => ({ ok: true as const, removed: 1 })),
    forgetAll: vi.fn(async () => ({ ok: true as const, removed: 3 }))
  }
  const assertMainWindow = vi.fn(over.assertMainWindow ?? (() => undefined))
  registerSpeakerIdentityIpc({
    ipcMain: { handle: (channel: string, fn: Handler) => void handlers.set(channel, fn) } as never,
    assertMainWindow,
    requireAuth: over.requireAuth ?? (() => true),
    service
  })
  return { handlers, service, assertMainWindow }
}

const rename = {
  scope: { kind: 'live', startedAt: 1_700_000_000_000 },
  from: 'Speaker 2',
  to: 'Jane Doe',
  remember: false
}
const call = (t: ReturnType<typeof register>, channel: string, raw?: unknown) => t.handlers.get(channel)!({}, raw)

describe('speaker identity IPC', () => {
  it('registers exactly the seven channels', () => {
    expect([...register().handlers.keys()].sort()).toEqual(Object.values(SPEAKER_IDENTITY_IPC).sort())
  })

  it('This is me and Not me validate their payloads, need a signed-in window and reach the service', async () => {
    const t = register()
    const scope = rename.scope
    expect(await call(t, SPEAKER_IDENTITY_IPC.thisIsMe, { scope, label: 'Speaker 2' })).toEqual({
      ok: true,
      relabel: { 'Speaker 2': 'You' }
    })
    expect(await call(t, SPEAKER_IDENTITY_IPC.notMe, { scope })).toEqual({ ok: true, relabel: { '': 'Speaker 2' } })
    expect(t.service.thisIsMe).toHaveBeenCalledWith({ scope, label: 'Speaker 2' })
    expect(t.service.notMe).toHaveBeenCalledWith({ scope })
    expect(await call(t, SPEAKER_IDENTITY_IPC.thisIsMe, { scope })).toEqual({ ok: false, reason: 'invalid' })
    expect(await call(t, SPEAKER_IDENTITY_IPC.notMe, { scope, label: 'x' })).toEqual({ ok: false, reason: 'invalid' })
    const out = register({ requireAuth: () => false })
    expect(await call(out, SPEAKER_IDENTITY_IPC.thisIsMe, { scope, label: 'Speaker 2' })).toEqual({
      ok: false,
      reason: 'unavailable'
    })
    expect(out.service.thisIsMe).not.toHaveBeenCalled()
  })

  it('every channel asserts the main window first and refuses other senders before any work', async () => {
    const t = register({
      assertMainWindow: () => {
        throw new Error('IPC denied')
      }
    })
    for (const channel of Object.values(SPEAKER_IDENTITY_IPC)) {
      await expect(call(t, channel, rename)).rejects.toThrow('IPC denied')
    }
    for (const method of Object.values(t.service)) expect(method).not.toHaveBeenCalled()
  })

  it('answers a signed-out window with nothing for rename and suggestions and calls no service method', async () => {
    const t = register({ requireAuth: () => false })
    expect(await call(t, SPEAKER_IDENTITY_IPC.rename, rename)).toEqual({ ok: false, reason: 'unavailable' })
    expect(await call(t, SPEAKER_IDENTITY_IPC.suggestions, { scope: rename.scope })).toEqual({
      source: 'none',
      names: []
    })
    expect(t.service.rename).not.toHaveBeenCalled()
    expect(t.service.suggestions).not.toHaveBeenCalled()
  })

  it('lists, deletes and forgets saved voices while signed out: they are local data only', async () => {
    const t = register({ requireAuth: () => false })
    expect(await call(t, SPEAKER_IDENTITY_IPC.profiles)).toEqual({
      ok: true,
      profiles: [{ name: 'Jane Doe', samples: 3 }]
    })
    expect(await call(t, SPEAKER_IDENTITY_IPC.deleteProfile, { name: 'Jane Doe' })).toEqual({ ok: true, removed: 1 })
    expect(await call(t, SPEAKER_IDENTITY_IPC.forgetAll)).toEqual({ ok: true, removed: 3 })
    expect(t.service.deleteProfile).toHaveBeenCalledWith('Jane Doe')
  })

  it('answers an invalid payload with invalid and calls no service method', async () => {
    const t = register()
    expect(await call(t, SPEAKER_IDENTITY_IPC.rename, { ...rename, extra: 1 })).toEqual({
      ok: false,
      reason: 'invalid'
    })
    expect(await call(t, SPEAKER_IDENTITY_IPC.rename, { ...rename, to: 'Speaker 4' })).toEqual({
      ok: false,
      reason: 'invalid'
    })
    expect(await call(t, SPEAKER_IDENTITY_IPC.rename, 'nope')).toEqual({ ok: false, reason: 'invalid' })
    expect(await call(t, SPEAKER_IDENTITY_IPC.deleteProfile, { name: '' })).toEqual({ ok: false, reason: 'invalid' })
    expect(await call(t, SPEAKER_IDENTITY_IPC.suggestions, {})).toEqual({ source: 'none', names: [] })
    expect(await call(t, SPEAKER_IDENTITY_IPC.forgetAll, { all: true })).toEqual({ ok: false, reason: 'invalid' })
    for (const method of Object.values(t.service)) expect(method).not.toHaveBeenCalled()
  })

  it('passes a valid payload through to the service', async () => {
    const t = register()
    expect(await call(t, SPEAKER_IDENTITY_IPC.rename, rename)).toEqual({ ok: true, renamedLines: 2, remembered: false })
    expect(t.service.rename).toHaveBeenCalledWith(rename)
    await call(t, SPEAKER_IDENTITY_IPC.suggestions, { scope: rename.scope })
    expect(t.service.suggestions).toHaveBeenCalledWith(rename.scope)
    await call(t, SPEAKER_IDENTITY_IPC.profiles)
    expect(t.service.profiles).toHaveBeenCalledOnce()
    await call(t, SPEAKER_IDENTITY_IPC.deleteProfile, { name: 'Jane Doe' })
    expect(t.service.deleteProfile).toHaveBeenCalledWith('Jane Doe')
    await call(t, SPEAKER_IDENTITY_IPC.forgetAll)
    expect(t.service.forgetAll).toHaveBeenCalledOnce()
  })

  it('refusals never echo the payload', async () => {
    const t = register()
    const refusal = await call(t, SPEAKER_IDENTITY_IPC.rename, { ...rename, note: 'secret' })
    expect(refusal).toEqual({ ok: false, reason: 'invalid' })
    expect(JSON.stringify(refusal)).not.toContain('secret')
  })
})
