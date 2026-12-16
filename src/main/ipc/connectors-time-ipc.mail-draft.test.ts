import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcMain } from 'electron'
import { IPC } from '@shared/ipc'
import { MAILTO_CUT_NOTE } from '@shared/mailto-bounded'
import { MAX_MAILTO_URL_CHARS } from '../features/feedback/ticket-email-dispatch'
import { registerConnectorsTimeIpc } from './connectors-time-ipc'

type Handler = (event: unknown, input?: unknown) => unknown

const handlers = new Map<string, Handler>()
const writeClipboardText = vi.fn<(text: string) => void>()
const openExternal = vi.fn<(url: string) => Promise<void>>()
const assertMainWindow = vi.fn()
let authed = true

function register(): void {
  const ipcMain = { handle: (channel: string, fn: Handler) => handlers.set(channel, fn) } as unknown as IpcMain
  registerConnectorsTimeIpc({
    ipcMain,
    assertMainWindow,
    requireAuth: () => authed,
    getSettings: vi.fn(),
    summarizeTimeSaved: vi.fn(),
    appendTimeSavedEvent: vi.fn(),
    estimateEmailSummaryMinutes: vi.fn(),
    outlookWriteStatus: vi.fn(),
    runConnectorWrite: vi.fn(),
    resolveWriteTargets: vi.fn(),
    writeClipboardText,
    openExternal
  } as unknown as Parameters<typeof registerConnectorsTimeIpc>[0])
}

const call = (input: unknown): Promise<{ opened: boolean; truncated: boolean; copied: boolean }> =>
  Promise.resolve(handlers.get(IPC.openMailDraft)!({}, input)) as Promise<{
    opened: boolean
    truncated: boolean
    copied: boolean
  }>

describe('mail:openDraft handler', () => {
  beforeEach(() => {
    handlers.clear()
    writeClipboardText.mockReset()
    openExternal.mockReset()
    openExternal.mockResolvedValue(undefined)
    assertMainWindow.mockReset()
    authed = true
    register()
  })

  it('005-US2-AS3: opens a short email and reports opened without touching the clipboard', async () => {
    const result = await call({ subject: 'Recap: Weekly (2026-12-16)', body: 'Hello\r\nWorld' })
    expect(result).toEqual({ opened: true, truncated: false, copied: false })
    expect(openExternal).toHaveBeenCalledTimes(1)
    const url = openExternal.mock.calls[0][0]
    expect(url.startsWith('mailto:?subject=Recap%3A%20Weekly')).toBe(true)
    expect(url).toContain('&body=Hello%0D%0AWorld')
    expect(writeClipboardText).not.toHaveBeenCalled()
  })

  it('005-US2-AS1: bounds the whole URL at the house limit, copies the full text and says so in the body', async () => {
    const body = Array.from({ length: 400 }, (_, i) => `- Ligne ${i}: réunion à Montréal`).join('\r\n')
    const result = await call({ subject: 'Récap', body })
    expect(result).toEqual({ opened: true, truncated: true, copied: true })
    const url = openExternal.mock.calls[0][0]
    expect(url.length).toBeLessThanOrEqual(MAX_MAILTO_URL_CHARS)
    expect(MAX_MAILTO_URL_CHARS).toBe(1900)
    expect(decodeURIComponent(url)).toContain(MAILTO_CUT_NOTE)
    expect(writeClipboardText).toHaveBeenCalledTimes(1)
    expect(writeClipboardText).toHaveBeenCalledWith(body)
  })

  it('005-US2-AS2: when the mail app cannot open, copies the full text and reports opened false', async () => {
    openExternal.mockRejectedValueOnce(new Error('No handler for mailto'))
    const result = await call({ subject: 'S', body: 'Short body' })
    expect(result).toEqual({ opened: false, truncated: false, copied: true })
    expect(writeClipboardText).toHaveBeenCalledTimes(1)
    expect(writeClipboardText).toHaveBeenCalledWith('Short body')
  })

  it('005-US2-AS2: a cut email that also fails to open copies once and reports both', async () => {
    openExternal.mockRejectedValueOnce(new Error('boom'))
    const body = 'x '.repeat(3000)
    const result = await call({ subject: 'S', body })
    expect(result).toEqual({ opened: false, truncated: true, copied: true })
    expect(writeClipboardText).toHaveBeenCalledTimes(1)
    expect(writeClipboardText).toHaveBeenCalledWith(body)
  })

  it('005-US2-AS2: a clipboard that refuses never turns an opened email into a failure', async () => {
    writeClipboardText.mockImplementation(() => {
      throw new Error('clipboard busy')
    })
    const result = await call({ subject: 'Recap', body: 'line\n'.repeat(2000) })
    expect(result).toEqual({ opened: true, truncated: true, copied: false })
    expect(openExternal).toHaveBeenCalledTimes(1)
  })

  it('005-US2-AS2: awaits openExternal before answering', async () => {
    let release: () => void = () => undefined
    openExternal.mockReturnValueOnce(new Promise<void>((resolve) => (release = resolve)))
    let settled = false
    const pending = call({ subject: 'S', body: 'b' }).then((r) => {
      settled = true
      return r
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(settled).toBe(false)
    release()
    expect(await pending).toEqual({ opened: true, truncated: false, copied: false })
  })

  it('005-FR-009: tolerates missing fields and still never sends anything', async () => {
    const result = await call({})
    expect(result).toEqual({ opened: true, truncated: false, copied: false })
    expect(openExternal.mock.calls[0][0].startsWith('mailto:?subject=')).toBe(true)
  })

  it('checks the sender and the sign-in before opening anything', async () => {
    authed = false
    await expect(call({ subject: 'S', body: 'b' })).rejects.toThrow('Not signed in.')
    expect(openExternal).not.toHaveBeenCalled()
    expect(writeClipboardText).not.toHaveBeenCalled()
    expect(assertMainWindow).toHaveBeenCalledTimes(1)
  })
})
