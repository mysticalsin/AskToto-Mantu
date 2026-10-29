import { describe, expect, it, vi } from 'vitest'
import { CONNECTOR_CONFIRM_IPC } from '@shared/connector-confirm'
import { registerConnectorConfirmIpc } from './connector-confirm-ipc'

type Handler = (event: unknown, payload?: unknown) => unknown
const DECISION = { proposalId: 'a'.repeat(32), nonce: 'b'.repeat(64), argsHash: 'c'.repeat(64), confirm: true }
const CONFIRM_WINDOW = { id: 31 }
const OVERLAY = { id: 7 }
const OWNER = 7

function setup(over: { auth?: boolean; attended?: boolean } = {}) {
  const handlers = new Map<string, Handler>()
  const ipcMain = { handle: vi.fn((channel: string, h: Handler) => handlers.set(channel, h)) }
  const broker = {
    current: vi.fn(() => ({ proposalId: null })),
    decide: vi.fn(() => ({ ok: true })),
    cancel: vi.fn(() => true)
  }
  const denied = vi.fn()
  // The surface answers for the confirm window's own top frame only, with the owner whose card it shows.
  const surface = {
    ownerFor: vi.fn((event: { sender: unknown; senderFrame?: { parent: unknown } | null }) =>
      event.sender === CONFIRM_WINDOW && event.senderFrame?.parent === null ? OWNER : null
    ),
    isAttended: vi.fn(() => over.attended ?? true)
  }
  registerConnectorConfirmIpc(ipcMain as never, {
    requireAuth: () => over.auth ?? true,
    broker: broker as never,
    surface,
    denied
  })
  const invoke = (channel: string, payload?: unknown, sender: unknown = CONFIRM_WINDOW, parent: unknown = null) =>
    handlers.get(channel)?.({ sender, senderFrame: { parent, url: 'file:///confirm-window.html' } }, payload)
  return { invoke, broker, denied }
}

const REQUEST_CHANNELS = Object.values(CONNECTOR_CONFIRM_IPC).filter((c) => !c.endsWith(':state'))

describe('connector confirm IPC (G64; G97 S-04)', () => {
  it('refuses the overlay on every channel: script in the main renderer can neither read nor decide a card', () => {
    const s = setup()
    for (const channel of REQUEST_CHANNELS) expect(() => s.invoke(channel, DECISION, OVERLAY)).toThrow()
    expect(s.broker.current).not.toHaveBeenCalled()
    expect(s.broker.decide).not.toHaveBeenCalled()
    expect(s.broker.cancel).not.toHaveBeenCalled()
    expect(s.denied).toHaveBeenCalledTimes(REQUEST_CHANNELS.length)
  })

  it('refuses a subframe of the confirm window', () => {
    const s = setup()
    for (const channel of REQUEST_CHANNELS) expect(() => s.invoke(channel, DECISION, CONFIRM_WINDOW, {})).toThrow()
    expect(s.broker.decide).not.toHaveBeenCalled()
  })

  it('takes the owner from the window main opened for the card, not the payload', async () => {
    const s = setup()
    await s.invoke(CONNECTOR_CONFIRM_IPC.decide, { ...DECISION, webContentsId: 99 })
    // The strict schema rejects a payload-supplied owner outright.
    expect(s.broker.decide).not.toHaveBeenCalled()
    await s.invoke(CONNECTOR_CONFIRM_IPC.decide, DECISION)
    expect(s.broker.decide).toHaveBeenCalledWith({ ...DECISION, webContentsId: OWNER })
    s.invoke(CONNECTOR_CONFIRM_IPC.current)
    expect(s.broker.current).toHaveBeenCalledWith(OWNER)
    s.invoke(CONNECTOR_CONFIRM_IPC.cancel, { proposalId: DECISION.proposalId, nonce: DECISION.nonce })
    expect(s.broker.cancel).toHaveBeenCalledWith({
      proposalId: DECISION.proposalId,
      nonce: DECISION.nonce,
      webContentsId: OWNER
    })
  })

  it('returns no card and accepts no decision when signed out', async () => {
    const s = setup({ auth: false })
    expect(s.invoke(CONNECTOR_CONFIRM_IPC.current)).toEqual({ proposalId: null })
    expect(await s.invoke(CONNECTOR_CONFIRM_IPC.decide, DECISION)).toEqual({ ok: false, reason: 'auth_required' })
    expect(s.broker.current).not.toHaveBeenCalled()
    expect(s.broker.decide).not.toHaveBeenCalled()
  })

  it('accepts a Confirm only while the confirm window is visible and focused; a Cancel needs no focus', async () => {
    const s = setup({ attended: false })
    expect(await s.invoke(CONNECTOR_CONFIRM_IPC.decide, DECISION)).toEqual({ ok: false, reason: 'not_attended' })
    expect(s.broker.decide).not.toHaveBeenCalled()
    await s.invoke(CONNECTOR_CONFIRM_IPC.decide, { ...DECISION, confirm: false })
    expect(s.broker.decide).toHaveBeenCalledWith({ ...DECISION, confirm: false, webContentsId: OWNER })
  })
})
