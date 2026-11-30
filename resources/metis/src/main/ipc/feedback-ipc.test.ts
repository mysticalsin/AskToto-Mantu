import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/feedback-ipc', getVersion: () => '9.9.9', isPackaged: false },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: Buffer) => Buffer.from(value).toString()
  },
  nativeImage: {
    createFromBuffer: () => ({
      isEmpty: () => false,
      getSize: () => ({ width: 640, height: 480 }),
      resize: function resize(this: { getSize(): { width: number; height: number } }) {
        return this
      },
      toJPEG: () => Buffer.from('jpeg-bytes')
    })
  }
}))

import { FEEDBACK_IPC } from '@shared/feedback-ipc'
import { FEEDBACK_CRASH_ACK } from '../features/feedback/crash-offer'
import { registerFeedbackIpc } from './feedback-ipc'

const TOKEN = 'sk-abcdefghijklmnopqrstuvwxyz1234'
const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

type Handler = (event: IpcMainInvokeEvent, raw?: unknown) => Promise<Record<string, unknown>>

async function harness(
  overrides: {
    auth?: boolean
    enroll?: 'unenrolled' | 'enrolled' | 'revoked'
    transport?: boolean
    ids?: string[]
    captureActive?: () => boolean
    localTicketDispatch?: (report: unknown, rawBody: string) => Promise<{ ok: boolean; ticketId: string }>
  } = {}
) {
  const userData = await mkdtemp(join(tmpdir(), 'feedback-ipc-'))
  dirs.push(userData)
  await mkdir(join(userData, 'logs'), { recursive: true })
  await writeFile(join(userData, 'logs', 'main.log'), `opened /Users/someone/notes ${TOKEN}`, { mode: 0o600 })
  const handlers = new Map<string, Handler>()
  const assertMainWindow = vi.fn()
  const capture = vi.fn(async () => ({ toPNG: () => Buffer.from('png') }))
  const exportDirectory = vi.fn(async () => ({
    ok: true as const,
    receipt: {
      destination: '/tmp/out',
      exportId: 'e',
      bytes: 1,
      sha256: 'ab',
      writtenAt: 't',
      conflictResolution: 'none',
      kind: 'diagnostics-bundle'
    },
    receiptLogged: true
  }))
  const audit = vi.fn()
  const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ ok: true, status: 'received' }), { status: 200 }))
  let now = 1_700_000_000_000
  registerFeedbackIpc({
    ipcMain: { handle: (channel: string, handler: unknown) => handlers.set(channel, handler as Handler) },
    assertMainWindow,
    requireAuth: () => overrides.auth !== false,
    overlay: () => ({ webContents: { capturePage: capture } }),
    userDataPath: () => userData,
    downloadsPath: () => join(userData, 'downloads'),
    appInfo: () => ({ version: '9.9.9', packaged: false, platform: 'darwin', arch: 'arm64' }),
    osVersion: () => 'test-os',
    priorShutdown: () => 'unclean',
    earlyDeath: () => null,
    captureActive: overrides.captureActive ?? (() => false),
    exporter: { exportDirectory } as never,
    audit,
    transport: () =>
      overrides.transport === false ? null : { url: 'https://operator.example', secret: 'fleet-secret' },
    deviceId: () => 'device-hash',
    enrollState: () => overrides.enroll ?? 'enrolled',
    encrypt: (plain) => {
      const body = Buffer.from(plain, 'utf8')
      const out = Buffer.alloc(body.length)
      for (let i = 0; i < body.length; i += 1) out[i] = body[i] ^ 0xa5
      return out
    },
    decrypt: (buf) => {
      const out = Buffer.alloc(buf.length)
      for (let i = 0; i < buf.length; i += 1) out[i] = buf[i] ^ 0xa5
      return out.toString('utf8')
    },
    encryptionAvailable: () => true,
    localTicketDispatch: overrides.localTicketDispatch as never,
    fetchImpl: fetchImpl as unknown as typeof fetch,
    now: () => now,
    newId: () => overrides.ids?.shift() ?? '22222222-2222-4222-8222-222222222222'
  })
  const event = {} as IpcMainInvokeEvent
  return {
    userData,
    handlers,
    assertMainWindow,
    capture,
    exportDirectory,
    audit,
    fetchImpl,
    setNow: (value: number) => {
      now = value
    },
    call: (channel: string, raw?: unknown) => handlers.get(channel)!(event, raw)
  }
}

const draft = {
  draftId: '11111111-1111-4111-8111-111111111111',
  kind: 'bug' as const,
  text: `failed ${TOKEN}`,
  includeLogs: true,
  includeScreenshot: true
}

describe('feedback IPC', () => {
  it('previews the exact bytes that send delivers', async () => {
    const h = await harness()
    const began = await h.call(FEEDBACK_IPC.begin)
    expect(began.ok).toBe(true)
    expect(h.capture).toHaveBeenCalledOnce()
    const preview = await h.call(FEEDBACK_IPC.preview, { ...draft, draftId: began.draftId })
    expect(preview.ok).toBe(true)
    const sent = await h.call(FEEDBACK_IPC.send, { ...draft, draftId: began.draftId })
    expect(sent).toMatchObject({ ok: true, status: 'sent' })
    const sentCall = h.fetchImpl.mock.calls as unknown as [string, RequestInit][]
    const body = String(sentCall[0][1].body)
    expect(createHash('sha256').update(body).digest('hex')).toBe(preview.sha256)
    expect(body).not.toContain(TOKEN)
    expect(body).not.toContain('/Users/someone')
    expect(h.fetchImpl).toHaveBeenCalledOnce()
    const audited = h.audit.mock.calls[0]
    expect(audited[0]).toBe('feedback.send')
    expect(Object.keys(audited[1] as object).sort()).toEqual(['bytes', 'files', 'kind', 'queued', 'screenshot'])
    expect(JSON.stringify(audited[1])).not.toContain(TOKEN)
  })

  it('queues after a failed delivery and saves the same payload', async () => {
    const h = await harness()
    h.fetchImpl.mockResolvedValueOnce(new Response('no', { status: 503 }))
    const began = await h.call(FEEDBACK_IPC.begin)
    const input = { ...draft, draftId: began.draftId, includeScreenshot: false }
    const preview = await h.call(FEEDBACK_IPC.preview, input)
    const queued = await h.call(FEEDBACK_IPC.send, input)
    expect(queued).toMatchObject({ ok: true, status: 'queued' })
    const names = await readdir(join(h.userData, 'feedback-outbox'))
    const raw = await readFile(join(h.userData, 'feedback-outbox', names[0]))
    expect(raw.includes(Buffer.from(TOKEN))).toBe(false)
    const again = await harness({ transport: false, enroll: 'unenrolled' })
    const beganSave = await again.call(FEEDBACK_IPC.begin)
    const saveInput = { ...draft, draftId: beganSave.draftId, includeScreenshot: true, text: 'plain report' }
    await again.call(FEEDBACK_IPC.preview, saveInput)
    const saved = await again.call(FEEDBACK_IPC.save, saveInput)
    expect(saved).toMatchObject({ ok: true, status: 'saved' })
    const savedCall = again.exportDirectory.mock.calls as unknown as [
      { kind: string; entries: { name: string; bytes: Buffer }[] }
    ][]
    const request = savedCall[0][0]
    expect(request.kind).toBe('feedback-report')
    expect(request.entries.map((entry) => entry.name).sort()).toEqual(['report.json', 'screenshot.jpg'])
    expect(again.audit).toHaveBeenCalledWith('feedback.save', expect.any(Object))
    expect(preview.ok).toBe(true)
  })

  it('refuses a signed-out caller, an expired draft, a path field, and a revoked seat', async () => {
    const signedOut = await harness({ auth: false })
    await expect(signedOut.call(FEEDBACK_IPC.begin)).resolves.toMatchObject({ ok: false })
    expect(signedOut.assertMainWindow).toHaveBeenCalled()
    expect(signedOut.capture).not.toHaveBeenCalled()

    const h = await harness()
    const began = await h.call(FEEDBACK_IPC.begin)
    h.setNow(1_700_000_000_000 + 11 * 60 * 1000)
    const stale = await h.call(FEEDBACK_IPC.preview, { ...draft, draftId: began.draftId })
    expect(stale.ok).toBe(false)
    const bad = await h.call(FEEDBACK_IPC.preview, { ...draft, draftId: began.draftId, path: '/tmp/secret' })
    expect(bad.ok).toBe(false)

    const revoked = await harness({ enroll: 'revoked' })
    const beganRevoked = await revoked.call(FEEDBACK_IPC.begin)
    const result = await revoked.call(FEEDBACK_IPC.send, { ...draft, draftId: beganRevoked.draftId })
    expect(result).toMatchObject({ ok: false, status: 'cancelled' })
    expect(revoked.fetchImpl).not.toHaveBeenCalled()
  })

  it('does not deliver one report twice when two sends overlap', async () => {
    const ids = [
      '22222222-2222-4222-8222-222222222221',
      '22222222-2222-4222-8222-222222222222',
      '33333333-3333-4333-8333-333333333331',
      '33333333-3333-4333-8333-333333333332'
    ]
    const h = await harness({ ids })
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    h.fetchImpl.mockImplementation(async () => {
      await gate
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    })
    const firstBegan = await h.call(FEEDBACK_IPC.begin)
    const secondBegan = await h.call(FEEDBACK_IPC.begin)
    const first = { ...draft, draftId: firstBegan.draftId, includeScreenshot: false, text: 'first report' }
    const second = { ...draft, draftId: secondBegan.draftId, includeScreenshot: false, text: 'second report' }
    const pending = Promise.all([h.call(FEEDBACK_IPC.send, first), h.call(FEEDBACK_IPC.send, second)])
    const started = Date.now()
    while (h.fetchImpl.mock.calls.length < 1 && Date.now() - started < 2_000) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
    const during = h.fetchImpl.mock.calls.length
    release()
    const results = await pending
    expect(during).toBe(1)
    expect(results.map((result) => result.status).sort()).toEqual(['sent', 'sent'])
    expect(h.fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('does not offer a crash report while capture is active, and offers once idle', async () => {
    let active = true
    const h = await harness({ captureActive: () => active })
    await writeFile(join(h.userData, 'crash-1.log'), 'trace', { mode: 0o600 })
    expect(await h.call(FEEDBACK_IPC.crashOffer)).toEqual({ offer: false })
    await expect(readFile(join(h.userData, FEEDBACK_CRASH_ACK), 'utf8')).rejects.toThrow()
    active = false
    expect(await h.call(FEEDBACK_IPC.crashOffer)).toEqual({ offer: true, kind: 'crash' })
    await expect(readFile(join(h.userData, FEEDBACK_CRASH_ACK), 'utf8')).rejects.toThrow()
  })

  it('hides the crash offer when capture state cannot be read and writes no ack', async () => {
    const h = await harness({
      captureActive: () => {
        throw new Error('capture state unreadable')
      }
    })
    await writeFile(join(h.userData, 'crash-2.log'), 'trace', { mode: 0o600 })
    expect(await h.call(FEEDBACK_IPC.crashOffer)).toEqual({ offer: false })
    await expect(readFile(join(h.userData, FEEDBACK_CRASH_ACK), 'utf8')).rejects.toThrow()
  })

  it('offers a crash report once and acknowledges it', async () => {
    const h = await harness()
    await writeFile(join(h.userData, 'crash-1.log'), 'trace', { mode: 0o600 })
    const offer = await h.call(FEEDBACK_IPC.crashOffer)
    expect(offer).toMatchObject({ offer: true, kind: 'crash' })
    expect(await h.call(FEEDBACK_IPC.crashAck)).toMatchObject({ ok: true })
    expect(await h.call(FEEDBACK_IPC.crashOffer)).toMatchObject({ offer: false })
  })

  it('uses email transport and dispatches a local ticket with Outlook Web receipt when not enrolled in Operator', async () => {
    const dispatch = vi.fn(async () => ({
      ok: true,
      ticketId: 'MFB-22222222',
      outlookWebUrl: 'https://outlook.office.com/mail/deeplink/compose?to=twalteur%40amaris.com',
      mailtoUrl: 'mailto:twalteur@amaris.com?subject=Ticket',
      copyText: 'To: twalteur@amaris.com\nSubject: Ticket'
    }))
    const h = await harness({ enroll: 'unenrolled', transport: false, localTicketDispatch: dispatch })
    const began = await h.call(FEEDBACK_IPC.begin)
    expect(began).toMatchObject({ ok: true, availability: { transport: 'email' } })
    const sent = await h.call(FEEDBACK_IPC.send, { ...draft, draftId: began.draftId, includeScreenshot: false })
    expect(sent).toEqual({
      ok: true,
      status: 'sent',
      ticketId: 'MFB-22222222',
      delivery: 'outlook-web',
      outlookWebUrl: 'https://outlook.office.com/mail/deeplink/compose?to=twalteur%40amaris.com',
      mailtoUrl: 'mailto:twalteur@amaris.com?subject=Ticket',
      copyText: 'To: twalteur@amaris.com\nSubject: Ticket'
    })
    expect(dispatch).toHaveBeenCalledOnce()
    expect(h.fetchImpl).not.toHaveBeenCalled()
    expect(h.audit).toHaveBeenCalledWith('feedback.send', expect.objectContaining({ queued: false }))
  })

  it('also dispatches local ticket receipt best-effort when enrolled in Operator', async () => {
    const dispatch = vi.fn(async () => ({
      ok: true,
      ticketId: 'MFB-22222222',
      outlookWebUrl: 'https://outlook.office.com/mail/deeplink/compose?to=twalteur%40amaris.com'
    }))
    const h = await harness({ enroll: 'enrolled', transport: true, localTicketDispatch: dispatch })
    const began = await h.call(FEEDBACK_IPC.begin)
    expect(began).toMatchObject({ ok: true, availability: { transport: 'operator' } })
    const sent = await h.call(FEEDBACK_IPC.send, { ...draft, draftId: began.draftId, includeScreenshot: false })
    expect(sent).toEqual({
      ok: true,
      status: 'sent',
      ticketId: 'MFB-22222222',
      delivery: 'operator',
      outlookWebUrl: 'https://outlook.office.com/mail/deeplink/compose?to=twalteur%40amaris.com'
    })
    expect(h.fetchImpl).toHaveBeenCalledOnce()
    expect(dispatch).toHaveBeenCalledOnce()
  })
})
