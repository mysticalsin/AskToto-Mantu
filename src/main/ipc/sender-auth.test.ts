import { describe, expect, it, vi } from 'vitest'
import { AuditEventRecordSchema } from '@shared/contracts/audit-event'
import { IPC } from '@shared/ipc'
import { InputSessionStopRequestSchema } from '@shared/input-session'
import { readModuleSource } from '../../test-helpers/module-source'
import { InputSessionAuthority } from '../input-session-authority'
import { createOwnerSessionAuthority } from '../lifecycle/owner-session-authority'
import {
  MAIN_URL,
  MAIN_WEB_CONTENTS_ID,
  fakeAssertMainWindow,
  senderEvent,
  type SenderKind,
  validRef
} from '../test-helpers/sender-auth-fixtures'
import { registerInputCaptureIpc } from './input-capture-ipc'
import {
  SenderRefusal,
  createSenderAuthorizer,
  gateOverlaySender,
  isMainWindowDenial,
  mainWindowSenderDenial,
  type SenderEventLike
} from './sender-auth'

vi.mock('electron', () => ({ app: {}, safeStorage: {}, webContents: {} }))
vi.mock('../auth', () => ({ authStatus: vi.fn(() => ({ signedIn: true })), authSessionGeneration: vi.fn(() => 5) }))
vi.mock('../logger', () => ({ auditLog: vi.fn() }))

const base = { surface: 'test.surface', allowedFrames: 'main-window-top' } as const
const notOwner = { ...base, requireOwner: false } as const
const owner = { ...base, requireOwner: true } as const

function setup(ownerSession?: { mint: ReturnType<typeof vi.fn>; validate: ReturnType<typeof vi.fn> }) {
  const audit = vi.fn()
  const gate = fakeAssertMainWindow()
  const session = ownerSession ?? {
    mint: vi.fn(() => validRef()),
    validate: vi.fn(() => ({ ok: true as const }))
  }
  const authorize = createSenderAuthorizer({
    assertMainWindow: gate.assert,
    ownerSession: session as never,
    currentContextRevision: () => 11,
    audit,
    now: () => 1_700_000_000_000
  })
  return { authorize, audit, gate, session }
}

function refusal(fn: () => unknown): SenderRefusal {
  try {
    fn()
  } catch (err) {
    expect(err).toBeInstanceOf(SenderRefusal)
    return err as SenderRefusal
  }
  throw new Error('expected a refusal')
}

describe('authorizeSender', () => {
  it('refuses a sender from the wrong window', () => {
    const { authorize, audit, gate } = setup()
    const err = refusal(() => authorize(senderEvent('wrong-window'), notOwner))
    expect(err.reason).toBe('wrong-window')
    expect(gate.denials).toEqual(['sender'])
    expect(audit).toHaveBeenCalledTimes(1)
  })

  it('refuses a subframe sender', () => {
    const { authorize } = setup()
    expect(refusal(() => authorize(senderEvent('subframe'), notOwner)).reason).toBe('subframe')
  })

  it('refuses a destroyed sender', () => {
    const { authorize } = setup()
    expect(refusal(() => authorize(senderEvent('destroyed-sender'), notOwner)).reason).toBe('destroyed')
  })

  it('refuses a stale auth generation and emits one content-free ipc.refused event', () => {
    const session = {
      mint: vi.fn(() => validRef()),
      validate: vi.fn(() => ({ ok: false as const, reason: 'stale-auth' as const }))
    }
    const { authorize, audit } = setup(session)
    const err = refusal(() => authorize(senderEvent('main'), owner))
    expect(err.reason).toBe('stale-auth')
    expect(audit).toHaveBeenCalledTimes(1)
    const [name, record] = audit.mock.calls[0]
    expect(name).toBe('ipc.refused')
    expect(AuditEventRecordSchema.safeParse(record).success).toBe(true)
    const json = JSON.stringify(record)
    for (const secret of ['person@example.com', 'app://', '12:3']) expect(json).not.toContain(secret)
  })

  it('returns the current OwnerSessionRef for the top main frame', () => {
    const authority = createOwnerSessionAuthority({
      identityId: () => 'person@example.com',
      tenantId: () => 'tenant-a',
      authGeneration: () => 5,
      currentContextRevision: () => 11,
      salt: () => Buffer.alloc(32, 1),
      webContentsIdOf: () => 7
    })
    const audit = vi.fn()
    const gate = fakeAssertMainWindow()
    const authorize = createSenderAuthorizer({
      assertMainWindow: gate.assert,
      ownerSession: authority,
      currentContextRevision: () => 11,
      audit
    })
    const event = senderEvent('main')
    const ref = authorize(event, owner)
    expect(ref.authGeneration).toBe(5)
    expect(ref.contextRevision).toBe(11)
    expect(ref.frameOwner).toBe('12:3')
    expect(authorize(event, owner)).toBe(ref)
    expect(authority.validate(ref, event.senderFrame as never)).toEqual({ ok: true })
    expect(audit).not.toHaveBeenCalled()
  })

  it('audits a subframe refusal with the reason token only', () => {
    const { authorize, audit } = setup()
    refusal(() => authorize(senderEvent('subframe'), notOwner))
    expect(audit).toHaveBeenCalledTimes(1)
    const record = audit.mock.calls[0][1]
    expect(record.reason).toBe('subframe')
    expect(record.surface).toBe('test.surface')
    expect(record.ownerKey).toBeNull()
    expect(record.sessionId).toBeNull()
  })

  it('refuses signed-out when no owner session can be minted', () => {
    const session = { mint: vi.fn(() => null), validate: vi.fn() }
    const { authorize, audit } = setup(session)
    expect(refusal(() => authorize(senderEvent('main'), owner)).reason).toBe('signed-out')
    expect(session.validate).not.toHaveBeenCalled()
    expect(audit).toHaveBeenCalledTimes(1)
  })

  it('requireOwner false returns null without minting', () => {
    const { authorize, session, audit } = setup()
    expect(authorize(senderEvent('main'), notOwner)).toBeNull()
    expect(session.mint).not.toHaveBeenCalled()
    expect(audit).not.toHaveBeenCalled()
  })

  it('refuses destroyed frame and missing frame', () => {
    const { authorize } = setup()
    expect(refusal(() => authorize(senderEvent('destroyed-frame'), notOwner)).reason).toBe('destroyed')
    expect(refusal(() => authorize(senderEvent('no-frame'), notOwner)).reason).toBe('destroyed')
  })

  it('an audit sink failure does not change the refusal', () => {
    const audit = vi.fn(() => {
      throw new Error('sink down')
    })
    const gate = fakeAssertMainWindow()
    const authorize = createSenderAuthorizer({
      assertMainWindow: gate.assert,
      ownerSession: { mint: vi.fn(), validate: vi.fn() } as never,
      currentContextRevision: () => 11,
      audit
    })
    expect(refusal(() => authorize(senderEvent('subframe'), notOwner)).reason).toBe('subframe')
    expect(audit).toHaveBeenCalledTimes(1)
  })

  it('main-window-any and overlay-top fail closed until wired', () => {
    const assertMainWindow = vi.fn()
    const authorize = createSenderAuthorizer({
      assertMainWindow,
      ownerSession: { mint: vi.fn(), validate: vi.fn() } as never,
      currentContextRevision: () => 11,
      audit: vi.fn()
    })
    for (const allowedFrames of ['main-window-any', 'overlay-top'] as const) {
      const err = refusal(() => authorize(senderEvent('main'), { ...notOwner, allowedFrames }))
      expect(err.reason).toBe('wrong-window')
    }
    expect(assertMainWindow).not.toHaveBeenCalled()
  })
})

const contents = { id: MAIN_WEB_CONTENTS_ID, getURL: () => MAIN_URL }

/** The same decision index.ts assertMainWindow makes, so both IPC paths share one helper. */
function recordingAssert(notes: string[]): (event: SenderEventLike) => void {
  return (event) => {
    const denial = mainWindowSenderDenial({
      windowReady: true,
      senderId: event.sender.id,
      mainContentsId: contents.id,
      sameSender: event.sender === contents,
      frame: event.senderFrame,
      mainUrl: () => contents.getURL()
    })
    if (denial === 'no_window') {
      notes.push(denial)
      throw new Error('Main window not available')
    }
    if (denial === 'sender' || (event.sender !== contents && event.sender.id !== contents.id)) {
      notes.push('sender')
      throw new Error('IPC denied: sender is not the main window')
    }
    if (denial === 'frame') {
      notes.push('frame')
      throw new Error('IPC denied: not main frame')
    }
  }
}

function captureHandlers(
  assertMainWindow: (event: SenderEventLike) => void,
  authorizeSender?: ReturnType<typeof vi.fn>
) {
  const handlers = new Map<string, (event: SenderEventLike, request?: unknown) => unknown>()
  const authority = new InputSessionAuthority({ token: () => 'a'.repeat(48), now: () => 1 })
  const never = { safeParse: () => ({ success: false as const }) }
  const handle = (channel: string, fn: (event: SenderEventLike, request?: unknown) => unknown): void => {
    handlers.set(channel, fn)
  }
  registerInputCaptureIpc<unknown, unknown>({
    ipcMain: { handle },
    assertMainWindow,
    requireAuth: () => true,
    inputSessionAuthority: authority,
    commandMicActivationAuthority: {
      mint: () => false,
      hasPending: () => false,
      consume: () => false,
      revokeAll: () => undefined
    },
    getWin: () => ({ isDestroyed: () => false, isVisible: () => true, webContents: { getURL: () => MAIN_URL } }),
    getCommandMicActivationLeaseId: () => null,
    setCommandMicActivationLeaseId: () => undefined,
    getCommandSpeechCapture: () => null,
    currentInputSessionContext: () => ({ authSessionGeneration: 5, contextRevision: 11 }),
    captureAuthSessionBoundary: () => () => true,
    commandMicAvailability: () => ({ ok: true as const }),
    commandMicActivationFrameFromEvent: () => null,
    commandMicOwner: () => null,
    commandSpeechOwnerFromEvent: () => null,
    commandLeaseCurrentAndAllowed: () => null,
    armCommandMicLeaseTimeout: () => undefined,
    clearCommandMicLeaseTimer: () => undefined,
    schemas: {
      inputSessionStop: InputSessionStopRequestSchema,
      commandSpeechStart: never,
      commandSpeechFrame: never,
      commandSpeechFinish: never,
      commandSpeechCancel: never
    },
    authorizeSender
  } as never)
  return handlers
}

describe('mainWindowSenderDenial (MF-53)', () => {
  it('denies a wrong window as sender and a subframe or url mismatch as frame', () => {
    const calls: string[] = []
    const denial = (kind: SenderKind) =>
      mainWindowSenderDenial({
        windowReady: true,
        senderId: senderEvent(kind).sender.id,
        mainContentsId: MAIN_WEB_CONTENTS_ID,
        sameSender: false,
        frame: senderEvent(kind).senderFrame,
        mainUrl: () => {
          calls.push(kind)
          return MAIN_URL
        }
      })
    expect(denial('wrong-window')).toBe('sender')
    expect(denial('subframe')).toBe('frame')
    expect(denial('no-frame')).toBe('frame')
    expect(
      mainWindowSenderDenial({
        windowReady: true,
        senderId: MAIN_WEB_CONTENTS_ID,
        mainContentsId: MAIN_WEB_CONTENTS_ID,
        sameSender: true,
        frame: { parent: null, url: 'app://other/index.html' },
        mainUrl: () => MAIN_URL
      })
    ).toBe('frame')
    expect(denial('main')).toBeNull()
    // A sender mismatch returns before the frame url is read. A missing frame does not read it either.
    expect(calls).not.toContain('wrong-window')
    expect(calls).not.toContain('no-frame')
    expect(calls).toContain('subframe')
  })

  it('returns no_window without reading the frame url when the window is not ready', () => {
    const mainUrl = vi.fn(() => MAIN_URL)
    expect(
      mainWindowSenderDenial({
        windowReady: false,
        senderId: MAIN_WEB_CONTENTS_ID,
        mainContentsId: null,
        sameSender: false,
        frame: null,
        mainUrl
      })
    ).toBe('no_window')
    expect(mainUrl).not.toHaveBeenCalled()
  })

  it('allows the same webContents object or the same id, and denies only when both differ', () => {
    const sender = contents
    expect(
      mainWindowSenderDenial({
        windowReady: true,
        senderId: 99,
        mainContentsId: MAIN_WEB_CONTENTS_ID,
        sameSender: true,
        frame: senderEvent('main').senderFrame,
        mainUrl: () => MAIN_URL
      })
    ).toBeNull()
    expect(
      mainWindowSenderDenial({
        windowReady: true,
        senderId: MAIN_WEB_CONTENTS_ID,
        mainContentsId: MAIN_WEB_CONTENTS_ID,
        sameSender: false,
        frame: senderEvent('main').senderFrame,
        mainUrl: () => MAIN_URL
      })
    ).toBeNull()
    expect(
      mainWindowSenderDenial({
        windowReady: true,
        senderId: sender.id,
        mainContentsId: MAIN_WEB_CONTENTS_ID,
        sameSender: sender === contents,
        frame: senderEvent('main').senderFrame,
        mainUrl: () => MAIN_URL
      })
    ).toBeNull()
  })

  it('denies a wrong window and a subframe from the main-window path and the input-capture path', () => {
    const direct: string[] = []
    const assertDirect = recordingAssert(direct)
    expect(() => assertDirect(senderEvent('wrong-window'))).toThrow('IPC denied: sender is not the main window')
    expect(() => assertDirect(senderEvent('subframe'))).toThrow('IPC denied: not main frame')
    expect(direct).toEqual(['sender', 'frame'])
    expect(isMainWindowDenial(new Error('Main window not available'))).toBe(true)
    expect(isMainWindowDenial(new Error('IPC denied: sender is not the main window'))).toBe(true)
    expect(isMainWindowDenial(new Error('IPC denied: not main frame'))).toBe(true)
    expect(isMainWindowDenial(new Error('IPC denied: sender is not the confirm window'))).toBe(false)
    expect(isMainWindowDenial('IPC denied: not main frame')).toBe(false)

    const throughGate: string[] = []
    const assertGate = recordingAssert(throughGate)
    const authorize = createSenderAuthorizer({
      assertMainWindow: assertGate,
      ownerSession: { mint: vi.fn(), validate: vi.fn() } as never,
      currentContextRevision: () => 11,
      audit: vi.fn()
    })
    const handlers = captureHandlers(assertGate, authorize as never)
    expect(() => handlers.get(IPC.inputSessionContext)!(senderEvent('wrong-window'))).toThrow(SenderRefusal)
    expect(() => handlers.get(IPC.inputSessionContext)!(senderEvent('subframe'))).toThrow(SenderRefusal)
    expect(throughGate).toEqual(['sender', 'frame'])

    const fallback: string[] = []
    const assertFallback = recordingAssert(fallback)
    const fallbackHandlers = captureHandlers(assertFallback)
    expect(() => fallbackHandlers.get(IPC.inputSessionContext)!(senderEvent('wrong-window'))).toThrow(
      'IPC denied: sender is not the main window'
    )
    expect(() => fallbackHandlers.get(IPC.inputSessionContext)!(senderEvent('subframe'))).toThrow(
      'IPC denied: not main frame'
    )
    expect(fallback).toEqual(['sender', 'frame'])

    const allowed: string[] = []
    const assertAllowed = recordingAssert(allowed)
    const allowedHandlers = captureHandlers(assertAllowed)
    expect(allowedHandlers.get(IPC.inputSessionContext)!(senderEvent('main'))).toEqual({
      authSessionGeneration: 5,
      contextRevision: 11
    })
    expect(allowed).toEqual([])
  })

  it('keeps command-mic on assertMainWindow and the confirm window on its own owner check', () => {
    const notes: string[] = []
    const authorizeSender = vi.fn(() => null)
    const handlers = captureHandlers(recordingAssert(notes), authorizeSender)
    expect(() => handlers.get(IPC.commandMicAvailability)!(senderEvent('wrong-window'))).toThrow(
      'IPC denied: sender is not the main window'
    )
    expect(notes).toEqual(['sender'])
    expect(authorizeSender).not.toHaveBeenCalled()

    const index = readModuleSource(__dirname, '../index').text
    const body = index.slice(index.indexOf('function assertMainWindow'), index.indexOf('function isMainWindowSender'))
    expect(body).toContain('mainWindowSenderDenial(')
    expect(body).toContain('rebindExclusiveMainWindow(event)')
    expect(body.indexOf('rebindExclusiveMainWindow(event)')).toBeLessThan(body.indexOf('sender is not the main window'))
    expect(body).toContain('event.sender.id !== contents.id')
    expect(body).toMatch(/if \(!win \|\| win\.isDestroyed\(\)\)/)
    const oneWayStart = index.indexOf('function isMainWindowSender')
    const oneWayEnd = index.indexOf('function showMessageBoxOnOverlay')
    const oneWay = index.slice(oneWayStart, oneWayEnd)
    expect(oneWay).toContain('rebindExclusiveMainWindow(event)')
    expect(oneWay).toContain('assertMainWindow(event)')
    expect(oneWay).toContain('isMainWindowDenial(')

    const capture = readModuleSource(__dirname, './input-capture-ipc').text
    expect(capture).toContain('gateOverlaySender(')
    const confirmAt = capture.indexOf('IPC.inputSessionConfirm')
    const validateAt = capture.indexOf('ownerSession.validate', confirmAt)
    const handlersConfirm = capture.indexOf('inputSessionHandlers.confirm', confirmAt)
    expect(validateAt).toBeGreaterThan(confirmAt)
    expect(handlersConfirm).toBeGreaterThan(validateAt)
    expect(capture).toContain('deps.assertMainWindow(event)')

    const confirm = readModuleSource(__dirname, './connector-confirm-ipc').text
    expect(confirm).toContain('IPC denied: sender is not the confirm window')
    expect(confirm).not.toContain('mainWindowSenderDenial')
    expect(confirm).not.toContain('gateOverlaySender')
    expect(confirm).not.toContain('assertMainWindow')
  })

  it('routes a present authorizer and the fallback through one gate helper', () => {
    const event = senderEvent('main')
    const authorizeSender = vi.fn(() => null)
    const assertMainWindow = vi.fn()
    gateOverlaySender(event, { authorizeSender, assertMainWindow, surface: 'inputSession' })
    expect(authorizeSender).toHaveBeenCalledWith(event, {
      surface: 'inputSession',
      requireOwner: false,
      allowedFrames: 'main-window-top'
    })
    expect(assertMainWindow).not.toHaveBeenCalled()
    gateOverlaySender(event, { assertMainWindow, surface: 'inputSession' })
    expect(assertMainWindow).toHaveBeenCalledWith(event)
  })
})
