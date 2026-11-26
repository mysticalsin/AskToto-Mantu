import { describe, expect, it, vi } from 'vitest'
import { CONNECTOR_CONFIRM_IPC, type ConnectorConfirmCard } from '@shared/connector-confirm'
import { createConnectorConfirmBroker } from './connector-confirm-broker'
import { createConnectorConfirmSurface, type ConfirmWindow } from './connector-confirm-surface'

const OWNER = 7
const ARGS = 'c'.repeat(64)

function fakeWindow() {
  const sender = { id: 31 }
  let closed: (() => void) | null = null
  let destroyed = false
  const sent: Array<{ channel: string; payload: unknown }> = []
  const win: ConfirmWindow & { sender: unknown; sent: typeof sent; userCloses(): void; focused: boolean } = {
    sender,
    sent,
    focused: true,
    isOwnTopFrame: (s, frame) => !destroyed && s === sender && !!frame && frame.parent === null,
    isAttended: () => !destroyed && win.focused,
    send: (channel, payload) => sent.push({ channel, payload }),
    showAndFocus: vi.fn(),
    close: () => {
      destroyed = true
      closed?.()
    },
    isDestroyed: () => destroyed,
    onClosed: (listener) => {
      closed = listener
    },
    userCloses: () => win.close()
  }
  return win
}

function setup() {
  const windows: ReturnType<typeof fakeWindow>[] = []
  let clock = 1_000
  let surface: ReturnType<typeof createConnectorConfirmSurface> | null = null
  const broker = createConnectorConfirmBroker({
    // Production delivery: the broker's pushes go to the surface, never to the overlay's webContents.
    send: (owner, state) => surface?.deliver(owner, state),
    catalogRevision: () => 1,
    now: () => clock,
    schedule: () => () => undefined
  })
  surface = createConnectorConfirmSurface({
    createWindow: () => {
      const w = fakeWindow()
      windows.push(w)
      return w
    },
    cancel: (input) => broker.cancel(input)
  })
  const issue = () =>
    broker.issue({
      ownerWebContentsId: OWNER,
      opId: 'outlook.mail.send',
      revision: 1,
      argsHash: ARGS,
      effectClass: 'send',
      summary: 'Send the recap',
      connectorLabel: 'Outlook'
    })
  return { broker, surface, windows, issue, advance: (ms: number) => (clock += ms) }
}

const frame = { parent: null, url: 'file:///confirm-window.html' }

describe('connector confirm surface (G97, S-04)', () => {
  it('a card opens the dedicated window; the overlay gets nothing that could approve it', async () => {
    const t = setup()
    const outcome = t.issue()
    expect(t.windows).toHaveLength(1)
    const w = t.windows[0] as ReturnType<typeof fakeWindow>
    // The overlay (owner 7) is not the confirm window: it has no owner to act for.
    expect(t.surface.ownerFor({ sender: { id: OWNER }, senderFrame: frame })).toBeNull()
    expect(t.surface.ownerFor({ sender: w.sender, senderFrame: { parent: {}, url: frame.url } })).toBeNull()
    expect(t.surface.ownerFor({ sender: w.sender, senderFrame: frame })).toBe(OWNER)
    const card = t.broker.current(OWNER) as ConnectorConfirmCard
    t.advance(400)
    expect(t.broker.decide({ ...card, confirm: true, webContentsId: OWNER })).toEqual({ ok: true })
    await expect(outcome).resolves.toMatchObject({ confirmed: true })
    // Settled: the window closes and no longer answers for anyone.
    expect(w.isDestroyed()).toBe(true)
    expect(t.surface.ownerFor({ sender: w.sender, senderFrame: frame })).toBeNull()
  })

  it('closing the window is a Cancel: nothing runs', async () => {
    const t = setup()
    const outcome = t.issue()
    ;(t.windows[0] as ReturnType<typeof fakeWindow>).userCloses()
    await expect(outcome).resolves.toEqual({ confirmed: false, reason: 'cancelled' })
  })

  it('a newer card replaces the older one in a fresh window; the attended check reads the confirm window', async () => {
    const t = setup()
    const first = t.issue()
    const second = t.issue()
    await expect(first).resolves.toEqual({ confirmed: false, reason: 'cancelled' })
    const live = t.windows.filter((w) => !w.isDestroyed())
    expect(live).toHaveLength(1)
    expect(t.surface.isAttended()).toBe(true)
    ;(live[0] as ReturnType<typeof fakeWindow>).focused = false
    expect(t.surface.isAttended()).toBe(false)
    t.broker.revokeAll('sign-out')
    await expect(second).resolves.toEqual({ confirmed: false, reason: 'revoked' })
    expect(t.windows.every((w) => w.isDestroyed())).toBe(true)
  })

  it('a card for an open window refreshes it in place', () => {
    const w = fakeWindow()
    const own = createConnectorConfirmSurface({ createWindow: () => w, cancel: vi.fn() })
    const card = { proposalId: 'a'.repeat(32) } as ConnectorConfirmCard
    own.deliver(OWNER, card)
    own.deliver(OWNER, { ...card, proposalId: 'b'.repeat(32) })
    expect(w.sent).toEqual([{ channel: CONNECTOR_CONFIRM_IPC.state, payload: { ...card, proposalId: 'b'.repeat(32) } }])
    // A close for another owner's card leaves this one open.
    own.deliver(99, { proposalId: null })
    expect(w.isDestroyed()).toBe(false)
  })
})
