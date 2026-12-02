import { describe, expect, it, vi } from 'vitest'
import { COMPANY_INTEL_IPC } from '@shared/live-coach/company-intel'
import { meetingKeyOf } from '@shared/live-coach/consent'
import { registerCompanyIntelIpc, type CompanyIntelIpcDeps } from './company-intel-ipc'

const BRIEF = { company: 'Acme', generatedAtMs: 1, bullets: [{ text: 'x', tip: '', sourceId: 'gdelt-news', sourceName: 'Reuters', date: '2026-11-12', url: 'https://www.reuters.com/a' }] }

function setup(over: Partial<CompanyIntelIpcDeps> = {}, consent = 'accepted') {
  const handlers = new Map<string, (e: unknown, raw?: unknown) => Promise<unknown>>()
  const authorizeSender = vi.fn()
  const cues = vi.fn(() => BRIEF)
  const test = vi.fn(async () => ({ kind: 'ready' as const, brief: BRIEF }))
  registerCompanyIntelIpc({
    ipcMain: { handle: (c: string, h: never) => void handlers.set(c, h) },
    authorizeSender,
    requireAuth: () => true,
    coachingAllowed: () => true,
    consent: { get: async () => consent as never },
    intel: { sources: () => [], test, cues, held: () => BRIEF },
    ...over
  })
  return { call: (c: string, raw?: unknown) => handlers.get(c)!({}, raw), authorizeSender, cues, test }
}

describe('company intel ipc', () => {
  it('authorizes the owner sender on every channel', async () => {
    const t = setup()
    await t.call(COMPANY_INTEL_IPC.sources)
    await t.call(COMPANY_INTEL_IPC.test, { company: 'Acme' })
    await t.call(COMPANY_INTEL_IPC.cues, { meetingStartedAt: 1000, mentions: [] })
    expect(t.authorizeSender).toHaveBeenCalledTimes(3)
    for (const [, opts] of t.authorizeSender.mock.calls) expect(opts).toMatchObject({ requireOwner: true, allowedFrames: 'main-window-top' })
  })
  it('cues need the recorded yes for that meeting', async () => {
    const t = setup({}, 'unset')
    expect(await t.call(COMPANY_INTEL_IPC.cues, { meetingStartedAt: 1000, mentions: [] })).toEqual({ brief: null })
    expect(t.cues).not.toHaveBeenCalled()
    expect(meetingKeyOf(1000)).toBeTruthy()
    expect(await setup().call(COMPANY_INTEL_IPC.cues, { meetingStartedAt: 1000, mentions: [] })).toEqual({ brief: BRIEF })
  })
  it('the pre-call brief needs sign-in and the organisation switch, and holds only the cache', async () => {
    expect(await setup().call(COMPANY_INTEL_IPC.brief)).toEqual({ brief: BRIEF })
    expect(await setup({ coachingAllowed: () => false }).call(COMPANY_INTEL_IPC.brief)).toEqual({ brief: null })
    expect(await setup({ requireAuth: () => false }).call(COMPANY_INTEL_IPC.brief)).toEqual({ brief: null })
  })
  it('refuses a payload that carries more than a name: a line, an extra key, too many mentions', async () => {
    const t = setup()
    expect(await t.call(COMPANY_INTEL_IPC.cues, { meetingStartedAt: 1000, mentions: [], line: 'we pay 40k' })).toEqual({ brief: null })
    expect(await t.call(COMPANY_INTEL_IPC.cues, { meetingStartedAt: 1000, mentions: ['a1', 'b2', 'c3', 'd4', 'e5', 'f6'] })).toEqual({ brief: null })
    expect(await t.call(COMPANY_INTEL_IPC.test, { company: 'Acme', title: 'secret' })).toEqual({ kind: 'off', brief: null })
    expect(t.cues).not.toHaveBeenCalled()
    expect(t.test).not.toHaveBeenCalled()
  })
  it('answers nothing when the organisation switched coaching off or nobody is signed in', async () => {
    const a = setup({ coachingAllowed: () => false })
    expect(await a.call(COMPANY_INTEL_IPC.test, { company: 'Acme' })).toEqual({ kind: 'off', brief: null })
    expect(await a.call(COMPANY_INTEL_IPC.cues, { meetingStartedAt: 1000, mentions: [] })).toEqual({ brief: null })
    const b = setup({ requireAuth: () => false })
    expect(await b.call(COMPANY_INTEL_IPC.sources)).toEqual({ sources: [] })
  })
  it('allows Settings company test via testAllowed while keeping live brief and cues off when liveCoach is off', async () => {
    const previewOnly = setup({ coachingAllowed: () => false, testAllowed: () => true })
    expect(await previewOnly.call(COMPANY_INTEL_IPC.test, { company: 'Acme' })).toEqual({ kind: 'ready', brief: BRIEF })
    expect(await previewOnly.call(COMPANY_INTEL_IPC.brief)).toEqual({ brief: null })
    expect(await previewOnly.call(COMPANY_INTEL_IPC.cues, { meetingStartedAt: 1000, mentions: [] })).toEqual({ brief: null })
    const orgOff = setup({ coachingAllowed: () => false, testAllowed: () => false })
    expect(await orgOff.call(COMPANY_INTEL_IPC.test, { company: 'Acme' })).toEqual({ kind: 'off', brief: null })
  })
})
