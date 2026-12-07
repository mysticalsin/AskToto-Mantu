import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { createScreenObservation, type CapturedFrame, type ScreenObservationDeps } from './screen-observation'

const SEED = 20261129

function harness(issuedLimit?: number) {
  let clock = 1_000_000
  let access = 'granted'
  let privateView = false
  const deps: ScreenObservationDeps = {
    captureOnce: async (request): Promise<CapturedFrame> => ({
      image: `synthetic-${clock}-${request.displayId}`,
      width: 32,
      height: 32,
      dispId: request.displayId,
      displayMismatch: false
    }),
    cursorDisplayId: () => 1,
    privateViewOn: () => privateView,
    privateViewBlockedError: () => new Error('private'),
    screenAccess: () => access,
    backgroundAllowed: () => false,
    prewarmAllowed: () => false,
    now: () => clock
  }
  const observation = createScreenObservation(issuedLimit === undefined ? deps : { ...deps, issuedLimit })
  return {
    observation,
    advance: (ms: number) => {
      clock += ms
    },
    setAccess: (next: string) => {
      access = next
    },
    setPrivateView: (next: boolean) => {
      privateView = next
    }
  }
}

describe('a screen send must be a frame from the current generation (0e8113b6)', () => {
  it('an unknown image, including empty, is refused', () => {
    const h = harness()
    fc.assert(
      fc.property(fc.string({ minLength: 0, maxLength: 48 }), (image) => {
        const verdict = h.observation.checkSend(image)
        expect(verdict.ok).toBe(false)
        if (!verdict.ok) expect(verdict.reason).toBe('stale')
      }),
      { seed: SEED, numRuns: 200 }
    )
  })

  it('a frame that falls out of the issued map is refused, and the newest ones stay', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 4 }),
        fc.integer({ min: 1, max: 6 }),
        async (limit, count) => {
          const h = harness(limit)
          const images: string[] = []
          for (let index = 0; index < count; index += 1) {
            if (index > 0) h.advance(10_000)
            const shot = await h.observation.capture({ reason: 'ask' })
            images.push(shot.image)
            expect(h.observation.checkSend(shot.image).ok).toBe(true)
          }
          const dropped = images.slice(0, Math.max(0, images.length - limit))
          const kept = images.slice(-limit)
          for (const image of dropped) expect(h.observation.checkSend(image).ok).toBe(false)
          for (const image of kept) expect(h.observation.checkSend(image).ok).toBe(true)
        }
      ),
      { seed: SEED, numRuns: 40 }
    )
  })

  it('revoke, a withdrawn grant, and Private View refuse the frame that was just issued', async () => {
    const revoked = harness()
    const first = await revoked.observation.capture({ reason: 'ask' })
    expect(revoked.observation.checkSend(first.image).ok).toBe(true)
    revoked.observation.revoke('signed-out')
    expect(revoked.observation.checkSend(first.image).ok).toBe(false)
    revoked.advance(10_000)
    const next = await revoked.observation.capture({ reason: 'ask' })
    expect(revoked.observation.checkSend(next.image).ok).toBe(true)
    expect(revoked.observation.checkSend(first.image).ok).toBe(false)

    const denied = harness()
    const granted = await denied.observation.capture({ reason: 'ask' })
    denied.setAccess('denied')
    expect(denied.observation.checkSend(granted.image).ok).toBe(false)

    const hidden = harness()
    const visible = await hidden.observation.capture({ reason: 'ask' })
    hidden.setPrivateView(true)
    expect(hidden.observation.checkSend(visible.image).ok).toBe(false)
    expect(hidden.observation.checkSend('')).toEqual({
      ok: false,
      reason: 'stale',
      message: 'That screenshot is no longer current. Capture the screen again.'
    })
  })
})
