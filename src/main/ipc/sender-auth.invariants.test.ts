import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'
import {
  SenderRefusal,
  brainReaderDenial,
  createSenderAuthorizer,
  decoderSenderDenial,
  gateOverlaySender,
  isMainWindowDenial,
  mainWindowSenderDenial,
  type SenderEventLike
} from './sender-auth'
import { validRef } from '../test-helpers/sender-auth-fixtures'

const SEED = 20261128
const RUNS = 200
const MAIN_ID = 7
const MAIN_URL = 'app://metis/index.html'
const DENIALS = [
  'Main window not available',
  'IPC denied: sender is not the main window',
  'IPC denied: not main frame'
] as const

const indexSrc = readFileSync(join(__dirname, '..', 'index' + String.fromCharCode(46) + 'ts'), 'utf8')

function between(start: string, end: string): string {
  const at = indexSrc.indexOf(start)
  expect(at, start).toBeGreaterThan(-1)
  const to = indexSrc.indexOf(end, at + start.length)
  expect(to, end).toBeGreaterThan(at)
  return indexSrc.slice(at, to)
}

type FrameKind = 'none' | 'destroyed' | 'sub' | 'top'
type Allowed = 'main-window-top' | 'main-window-any' | 'overlay-top'

interface AuthCase {
  allowed: Allowed
  senderId: number
  senderDestroyed: boolean
  frameKind: FrameKind
  urlMatch: boolean
  requireOwner: boolean
  minted: boolean
}

function eventFor(input: AuthCase): SenderEventLike {
  const sender = { id: input.senderId, isDestroyed: () => input.senderDestroyed }
  if (input.frameKind === 'none') return { sender, senderFrame: null }
  return {
    sender,
    senderFrame: {
      parent: input.frameKind === 'sub' ? { nested: true } : null,
      url: input.urlMatch ? MAIN_URL : `${MAIN_URL}/other`,
      processId: 1,
      routingId: 1,
      isDestroyed: () => input.frameKind === 'destroyed'
    }
  }
}

function expected(input: AuthCase): 'wrong-window' | 'subframe' | 'destroyed' | 'signed-out' | 'allow' {
  if (input.allowed !== 'main-window-top') return 'wrong-window'
  if (input.senderDestroyed || input.frameKind === 'none' || input.frameKind === 'destroyed') return 'destroyed'
  if (input.frameKind === 'sub') return 'subframe'
  if (input.senderId !== MAIN_ID || !input.urlMatch) return 'wrong-window'
  if (!input.requireOwner) return 'allow'
  if (!input.minted) return 'signed-out'
  return 'allow'
}

describe('INV-40 IPC sender', () => {
  it('INV-40 bug class: wrong sender, subframe, missing frame, and non-main URL are denied', () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.integer({ min: 0, max: 20 }),
        fc.integer({ min: 0, max: 20 }),
        fc.boolean(),
        fc.constantFrom('missing', 'sub', 'match', 'other'),
        (windowReady, senderId, mainId, sameSender, shape) => {
          let reads = 0
          const frame =
            shape === 'missing'
              ? null
              : {
                  parent: shape === 'sub' ? { nested: true } : null,
                  url: shape === 'match' ? 'app://metis/index.html' : 'app://metis/other'
                }
          const denial = mainWindowSenderDenial({
            windowReady,
            senderId,
            mainContentsId: mainId,
            sameSender,
            frame,
            mainUrl: () => {
              reads += 1
              return 'app://metis/index.html'
            }
          })
          if (!windowReady) return denial === 'no_window' && reads === 0
          const senderOk = sameSender || senderId === mainId
          if (!senderOk) return denial === 'sender' && reads === 0
          if (!frame) return denial === 'frame' && reads === 0
          if (frame.parent !== null || frame.url !== 'app://metis/index.html') return denial === 'frame' && reads === 1
          return denial === null && reads === 1
        }
      ),
      { seed: SEED, numRuns: RUNS }
    )
  })

  it('INV-40 authorize refuses every frame that is not the live main top frame', () => {
    fc.assert(
      fc.property(
        fc.record<AuthCase>({
          allowed: fc.constantFrom<Allowed>('main-window-top', 'main-window-any', 'overlay-top'),
          senderId: fc.integer({ min: 1, max: 12 }),
          senderDestroyed: fc.boolean(),
          frameKind: fc.constantFrom<FrameKind>('none', 'destroyed', 'sub', 'top'),
          urlMatch: fc.boolean(),
          requireOwner: fc.boolean(),
          minted: fc.boolean()
        }),
        (input) => {
          const audit = vi.fn()
          const authorize = createSenderAuthorizer({
            assertMainWindow: (event) => {
              const denial = mainWindowSenderDenial({
                windowReady: true,
                senderId: event.sender.id,
                mainContentsId: MAIN_ID,
                sameSender: event.sender.id === MAIN_ID,
                frame: event.senderFrame,
                mainUrl: () => MAIN_URL
              })
              if (denial === 'sender') throw new Error('IPC denied: sender is not the main window')
              if (denial === 'frame') throw new Error('IPC denied: not main frame')
            },
            ownerSession: {
              mint: () => (input.minted ? validRef() : null),
              validate: () => ({ ok: true as const })
            },
            currentContextRevision: () => 11,
            audit,
            now: () => 1_700_000_000_000
          })
          const want = expected(input)
          const event = eventFor(input)
          const surface = 'inv40.gate'
          try {
            const ref = input.requireOwner
              ? authorize(event, { surface, requireOwner: true, allowedFrames: input.allowed })
              : authorize(event, { surface, requireOwner: false, allowedFrames: input.allowed })
            if (want !== 'allow') return false
            if (input.requireOwner) return ref !== null && audit.mock.calls.length === 0
            return ref === null && audit.mock.calls.length === 0
          } catch (error) {
            if (!(error instanceof SenderRefusal) || error.reason !== want) return false
            const payload = JSON.stringify(audit.mock.calls[0]?.[1] ?? {})
            return audit.mock.calls.length === 1 && !payload.includes(MAIN_URL) && !payload.includes('other')
          }
        }
      ),
      { seed: SEED, numRuns: RUNS }
    )
  })

  it('INV-40 one-way denial messages are exactly the three main-window errors', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 80 }), (message) => {
        const hit = (DENIALS as readonly string[]).includes(message)
        return isMainWindowDenial(new Error(message)) === hit
      }),
      { seed: SEED, numRuns: RUNS }
    )
    fc.assert(
      fc.property(fc.oneof(fc.string({ maxLength: 40 }), fc.integer(), fc.constant(null)), (value) => {
        return isMainWindowDenial(value) === false
      }),
      { seed: SEED, numRuns: RUNS }
    )
  })

  it('INV-40 overlay gate uses the authorizer when it is wired, otherwise the main-window check', () => {
    fc.assert(
      fc.property(fc.boolean(), (wired) => {
        const event = eventFor({
          allowed: 'main-window-top',
          senderId: MAIN_ID,
          senderDestroyed: false,
          frameKind: 'top',
          urlMatch: true,
          requireOwner: false,
          minted: false
        })
        const authorizeSender = vi.fn()
        const assertMainWindow = vi.fn()
        if (wired) {
          gateOverlaySender(event, { authorizeSender, assertMainWindow, surface: 'inv40.overlay' })
          return authorizeSender.mock.calls.length === 1 && assertMainWindow.mock.calls.length === 0
        }
        gateOverlaySender(event, { assertMainWindow, surface: 'inv40.overlay' })
        return assertMainWindow.mock.calls.length === 1
      }),
      { seed: SEED, numRuns: RUNS }
    )
  })

  it('INV-40 brain reader and import decoder decisions', () => {
    fc.assert(
      fc.property(fc.boolean(), fc.constantFrom('none', 'sub', 'top'), (intelligence, shape) => {
        const frame = shape === 'none' ? null : { parent: shape === 'sub' ? {} : null }
        const denial = brainReaderDenial({ intelligence, frame })
        if (!intelligence) return denial === 'main'
        if (shape !== 'top') return denial === 'frame'
        return denial === null
      }),
      { seed: SEED, numRuns: RUNS }
    )
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.boolean(),
        fc.constantFrom('none', 'sub', 'match', 'other'),
        fc.boolean(),
        (ready, same, shape, hasUrl) => {
          const frame =
            shape === 'none'
              ? null
              : { parent: shape === 'sub' ? {} : null, url: shape === 'other' ? 'decoder://else' : 'decoder://job' }
          const denial = decoderSenderDenial({
            decoderReady: ready,
            sameSender: same,
            frame,
            expectedUrl: hasUrl ? 'decoder://job' : ''
          })
          if (!ready || !same) return denial === 'sender'
          const urlOk = shape === 'match' && hasUrl
          if (!frame || frame.parent !== null || !urlOk) return denial === 'frame'
          return denial === null
        }
      ),
      { seed: SEED, numRuns: RUNS }
    )
  })

  it('INV-40 index wires the shared denial helpers and one-way listeners return', () => {
    const main = between('function assertMainWindow', 'function isMainWindowSender')
    expect(main).toContain('mainWindowSenderDenial(')
    const oneWay = between('function isMainWindowSender', 'function showMessageBoxOnOverlay')
    expect(oneWay).toContain('isMainWindowDenial(')
    expect(oneWay).toContain('assertMainWindow(event)')
    const brain = between('function assertBrainReader', 'const importJobView')
    expect(brain).toContain('brainReaderDenial(')
    expect(brain).toContain('isIntelligenceSender(event.sender)')
    const decoder = between('function assertDecoderSender', 'function isDecoderSender')
    expect(decoder).toContain('decoderSenderDenial(')
    expect(decoder).toContain('decoderWin.webContents')
    expect(decoder).toContain('decoderExpectedUrl')
    for (const [start, end] of [
      ['ipcMain.on(IPC.onboardingEnter', 'ipcMain.on(IPC.onboardingExit'],
      ['ipcMain.on(IPC.onboardingExit', 'ipcMain.handle(IPC.settingsSet']
    ] as const) {
      const body = between(start, end)
      expect(body).toContain('if (!isMainWindowSender(e)) return')
    }
    for (const start of ['ipcMain.on(IPC.importDecoderReady', 'ipcMain.on(IPC.importDecoderSourceAck']) {
      const body = indexSrc.slice(indexSrc.indexOf(start), indexSrc.indexOf(start) + 280)
      expect(body).toContain('if (!isDecoderSender(e))')
      expect(body).toContain('return')
    }
  })
})
