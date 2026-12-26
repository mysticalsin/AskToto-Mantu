import { describe, expect, it } from 'vitest'
import { MEETING_START_GRANT_TTL_MS, startGrantLikelyExpired } from '@shared/meeting-start-grant'
import {
  MEETING_START_ACTION,
  MeetingStartActivationAuthority,
  type MeetingStartAction,
  type MeetingStartActivationFrame,
  type MeetingStartActivationState,
  type MeetingStartMintDenial
} from './meeting-start-activation-authority'

const CONSENT_ACK_MS = 6_000

type Writable<T> = { -readonly [K in keyof T]: T[K] }

function world(now = 0) {
  let clock = now
  const state: Writable<MeetingStartActivationState> = {
    mainWebContentsId: 7,
    mainFrameId: '1:2',
    isWindowVisible: true,
    isAuthenticated: true,
    isStartAllowed: true,
    currentUrl: 'app://metis/index.html',
    context: { authSessionGeneration: 3, contextRevision: 4 }
  }
  const frame: Writable<MeetingStartActivationFrame> = {
    webContentsId: 7,
    frameId: '1:2',
    isTopFrame: true,
    url: 'app://metis/index.html'
  }
  const authority = new MeetingStartActivationAuthority({ state: () => state, now: () => clock })
  return { authority, state, frame, setNow: (next: number) => { clock = next } }
}

describe('meeting start grant invariants', () => {
  it('INV-26 mint and consume flags, checked to bound 16', () => {
    const flags = [true, false]
    for (const visible of flags) {
      for (const authed of flags) {
        for (const allowed of flags) {
          for (const top of flags) {
            const { authority, state, frame } = world()
            state.isWindowVisible = visible
            state.isAuthenticated = authed
            state.isStartAllowed = allowed
            frame.isTopFrame = top
            const ok = visible && authed && allowed && top
            const label = `v=${visible} a=${authed} s=${allowed} top=${top}`
            expect(authority.mint(frame, MEETING_START_ACTION), label).toBe(ok)
            expect(authority.hasPending(frame), label).toBe(ok)
            expect(authority.consume(frame, MEETING_START_ACTION), label).toBe(ok)
            expect(authority.consume(frame, MEETING_START_ACTION), label).toBe(false)
            expect(authority.hasPending(frame), label).toBe(false)
          }
        }
      }
    }
  })

  it('INV-26 a grant is single-use and dies on revoke, clock, or frame change, checked to bound 10', () => {
    const minted = world()
    expect(minted.authority.mint(minted.frame, MEETING_START_ACTION)).toBe(true)
    expect(minted.authority.mint(minted.frame, MEETING_START_ACTION)).toBe(true)
    minted.setNow(CONSENT_ACK_MS)
    expect(minted.authority.consume(minted.frame, MEETING_START_ACTION)).toBe(true)
    expect(minted.authority.consume(minted.frame, MEETING_START_ACTION)).toBe(false)

    const expired = world()
    expect(expired.authority.mint(expired.frame, MEETING_START_ACTION)).toBe(true)
    expired.setNow(MEETING_START_GRANT_TTL_MS - 1)
    expect(expired.authority.consume(expired.frame, MEETING_START_ACTION)).toBe(true)
    const dead = world()
    expect(dead.authority.mint(dead.frame, MEETING_START_ACTION)).toBe(true)
    dead.setNow(MEETING_START_GRANT_TTL_MS)
    expect(dead.authority.consume(dead.frame, MEETING_START_ACTION)).toBe(false)
    expect(dead.authority.hasPending(dead.frame)).toBe(false)

    const revoked = world()
    expect(revoked.authority.mint(revoked.frame, MEETING_START_ACTION)).toBe(true)
    expect(revoked.authority.revokeAll()).toBeUndefined()
    expect(revoked.authority.consume(revoked.frame, MEETING_START_ACTION)).toBe(false)

    const mutations: Array<(box: ReturnType<typeof world>) => void> = [
      (box) => { box.state.isWindowVisible = false },
      (box) => { box.state.isAuthenticated = false },
      (box) => { box.state.isStartAllowed = false },
      (box) => { box.state.context.authSessionGeneration += 1 },
      (box) => { box.state.context.contextRevision += 1 },
      (box) => { box.state.currentUrl = 'app://metis/other.html' },
      (box) => { box.frame.frameId = '1:9' },
      (box) => { box.frame.webContentsId = 8 },
      (box) => { box.frame.isTopFrame = false },
      (box) => { box.frame.url = 'app://metis/other.html' }
    ]
    for (const [index, mutate] of mutations.entries()) {
      const box = world()
      expect(box.authority.mint(box.frame, MEETING_START_ACTION), `mutate ${index}`).toBe(true)
      mutate(box)
      expect(box.authority.consume(box.frame, MEETING_START_ACTION), `consume ${index}`).toBe(false)
      expect(box.authority.hasPending(box.frame), `pending ${index}`).toBe(false)
    }
  })

  it('INV-26 a discarded grant does not revive when the frame is restored', () => {
    const box = world()
    expect(box.authority.mint(box.frame, MEETING_START_ACTION)).toBe(true)
    box.state.isWindowVisible = false
    expect(box.authority.hasPending(box.frame)).toBe(false)
    box.state.isWindowVisible = true
    expect(box.authority.consume(box.frame, MEETING_START_ACTION)).toBe(false)
    expect(box.authority.mint(box.frame, MEETING_START_ACTION)).toBe(true)
    expect(box.authority.consume(box.frame, MEETING_START_ACTION)).toBe(true)
  })

  it('INV-26 a second mint keeps the original deadline, checked to bound 2', () => {
    const kept = world()
    expect(kept.authority.mint(kept.frame, MEETING_START_ACTION)).toBe(true)
    kept.setNow(9_000)
    expect(kept.authority.mint(kept.frame, MEETING_START_ACTION)).toBe(true)
    kept.setNow(MEETING_START_GRANT_TTL_MS - 1)
    expect(kept.authority.consume(kept.frame, MEETING_START_ACTION)).toBe(true)

    const expired = world()
    expect(expired.authority.mint(expired.frame, MEETING_START_ACTION)).toBe(true)
    expired.setNow(9_000)
    expect(expired.authority.mint(expired.frame, MEETING_START_ACTION)).toBe(true)
    expired.setNow(MEETING_START_GRANT_TTL_MS)
    expect(expired.authority.consume(expired.frame, MEETING_START_ACTION)).toBe(false)
    expect(expired.authority.hasPending(expired.frame)).toBe(false)
  })

  it('INV-26 a bad clock or the wrong action cannot spend a live grant', () => {
    const box = world()
    expect(box.authority.mint(box.frame, MEETING_START_ACTION)).toBe(true)
    expect(box.authority.consume(box.frame, 'meeting.stop' as MeetingStartAction)).toBe(false)
    expect(box.authority.hasPending(box.frame)).toBe(true)
    box.setNow(Number.NaN)
    expect(box.authority.hasPending(box.frame)).toBe(false)
    expect(box.authority.consume(box.frame, MEETING_START_ACTION)).toBe(false)
    box.setNow(0)
    expect(box.authority.consume(box.frame, MEETING_START_ACTION)).toBe(false)
    expect(box.authority.hasPending(box.frame)).toBe(false)
  })

  it('INV-26 a blank url or a missing main frame cannot mint', () => {
    const blank = world()
    blank.state.currentUrl = ''
    blank.frame.url = ''
    expect(blank.authority.mintDenial(blank.frame, MEETING_START_ACTION)).toBe('frame-not-current')
    expect(blank.authority.mint(blank.frame, MEETING_START_ACTION)).toBe(false)
    const missing = world()
    missing.state.mainWebContentsId = null
    expect(missing.authority.mintDenial(missing.frame, MEETING_START_ACTION)).toBe('frame-not-current')
    expect(missing.authority.mint(missing.frame, MEETING_START_ACTION)).toBe(false)
  })

  it('INV-26 mint refusal codes and a non-finite clock, checked to bound 6', () => {
    const { authority, frame } = world()
    expect(authority.mint(frame, 'meeting.stop' as MeetingStartAction)).toBe(false)
    expect(authority.hasPending(frame)).toBe(false)
    const broken = new MeetingStartActivationAuthority({
      state: () => world().state,
      now: () => Number.NaN
    })
    const reason: MeetingStartMintDenial | null = broken.mintDenial(frame, MEETING_START_ACTION)
    expect(reason).toBe('clock-invalid')
    expect(broken.mint(frame, MEETING_START_ACTION)).toBe(false)
    expect(broken.hasPending(frame)).toBe(false)
  })

  it('bug class grant TTL: 10s outlives a 6s consent ack, checked to bound 7', () => {
    expect(MEETING_START_GRANT_TTL_MS).toBe(10_000)
    expect(MEETING_START_GRANT_TTL_MS).toBeGreaterThan(CONSENT_ACK_MS)
    for (let elapsed = 0; elapsed <= CONSENT_ACK_MS; elapsed += 1_000) {
      expect(startGrantLikelyExpired(0, elapsed), `elapsed ${elapsed}`).toBe(false)
      const box = world()
      expect(box.authority.mint(box.frame, MEETING_START_ACTION)).toBe(true)
      box.setNow(elapsed)
      expect(box.authority.consume(box.frame, MEETING_START_ACTION), `consume ${elapsed}`).toBe(true)
    }
    const edge = MEETING_START_GRANT_TTL_MS - 1_000
    expect(startGrantLikelyExpired(0, edge - 1)).toBe(false)
    expect(startGrantLikelyExpired(0, edge)).toBe(true)
    let now = 0
    const restored = world()
    const short = new MeetingStartActivationAuthority({
      state: () => restored.state,
      now: () => now,
      ttlMs: 5_000
    })
    expect(short.mint(restored.frame, MEETING_START_ACTION)).toBe(true)
    now = CONSENT_ACK_MS
    expect(short.consume(restored.frame, MEETING_START_ACTION)).toBe(false)
  })
})
