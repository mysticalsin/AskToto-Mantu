import { tmpdir } from 'node:os'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcMain } from 'electron'
import { IPC } from '@shared/ipc'
import type { MailDraftResult } from '@shared/mail-draft'
import { registerConnectorsTimeIpc } from './connectors-time-ipc'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
// Outlook never takes the draft here, so every platform exercises the mail: and clipboard paths.
vi.mock('../platform/outlook-desktop', () => ({ openEmlInDesktopOutlook: async () => false }))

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

// async, like ipcMain.handle: a synchronous throw in the handler becomes a rejected invoke.
const call = async (input: unknown): Promise<MailDraftResult> =>
  (await handlers.get(IPC.openMailDraft)!({}, input)) as MailDraftResult

describe('mail:openDraft handler (the follow-up draft shared with the one-click recap)', () => {
  beforeEach(() => {
    handlers.clear()
    writeClipboardText.mockReset()
    openExternal.mockReset()
    openExternal.mockResolvedValue(undefined)
    assertMainWindow.mockReset()
    authed = true
    register()
  })

  it('005-US2-AS3: opens a short email whole and reports opened without touching the clipboard', async () => {
    const result = await call({ subject: 'Recap: Weekly (2026-12-16)', body: 'Hello\r\nWorld' })
    expect(result).toEqual({ via: 'mail', opened: true, copied: false })
    const url = openExternal.mock.calls[0][0]
    expect(url.startsWith('mailto:?subject=Recap%3A%20Weekly')).toBe(true)
    expect(url).toContain('&body=Hello%0D%0AWorld')
    expect(writeClipboardText).not.toHaveBeenCalled()
  })

  it('005-US2-AS1: a long recap is never cut: the full text is copied and the email holds a paste line', async () => {
    // About 96k encoded chars: past the macOS link limit (32000) as well, so the test holds on every platform.
    const body = Array.from({ length: 1500 }, (_, i) => `- Ligne ${i}: réunion à Montréal`).join('\r\n')
    const result = await call({ subject: 'Récap', body })
    expect(result).toEqual({ via: 'mail', opened: true, copied: true })
    expect(writeClipboardText).toHaveBeenCalledWith(body)
    expect(decodeURIComponent(openExternal.mock.calls[0][0])).toContain('Métis copied the full text.')
  })

  it('005-US2-AS2: when the mail app cannot open, copies the full text and reports opened false', async () => {
    openExternal.mockRejectedValueOnce(new Error('No handler for mailto'))
    const result = await call({ subject: 'S', body: 'Short body' })
    expect(result).toEqual({ via: 'mail', opened: false, copied: true })
    expect(writeClipboardText).toHaveBeenCalledWith('Short body')
  })

  it('005-FR-009: tolerates missing fields and still never sends anything', async () => {
    const result = await call({})
    expect(result).toEqual({ via: 'mail', opened: true, copied: false })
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
