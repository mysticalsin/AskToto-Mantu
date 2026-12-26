import { describe, expect, it, vi } from 'vitest'
import type { CoachSourceStatus, CoachSourceTip } from '@shared/live-coach/sources'
import type { CaptureItem } from '@shared/live-coach/types'
import type { TranscriptLine } from '@shared/transcript-line'
import { SOURCE_QUERY_GAP_MS, createCoachSourceFeed } from './coach-source-feed'
import { confirmCueAction } from './cue-action'

const row = (over: Partial<CoachSourceStatus> = {}): CoachSourceStatus => ({
  id: 'spotlight-ref',
  label: 'Spotlight Ref',
  role: 'read',
  slot: true,
  connected: true,
  allowed: true,
  note: 'ready',
  ...over
})
const clickup = (over: Partial<CoachSourceStatus> = {}): CoachSourceStatus => ({
  id: 'bidstack',
  label: 'Polo Pre-Sales',
  role: 'action',
  slot: false,
  connected: true,
  allowed: true,
  note: 'ready',
  pushTool: 'clickup_create_task',
  ...over
})
const tip: CoachSourceTip = { kind: 'reference', sourceId: 'spotlight-ref', title: 'Acme rollout', why: 'Same industry' }
const them = (text: string, t = 1): TranscriptLine => ({ speaker: 'them', text, t, provisional: false }) as TranscriptLine
const promise = (over: Partial<CaptureItem> = {}): CaptureItem => ({
  kind: 'commitment',
  text: 'I will send the security pack by Friday',
  t: 9000,
  by: 'you',
  source: 'local',
  ...over
})

function setup(list: CoachSourceStatus[], tips: CoachSourceTip[] = [tip]) {
  const sourcesList = vi.fn(async () => list)
  const sourcesQuery = vi.fn(
    async (_r: { meetingStartedAt: number; company: string | null; topics: string[] }) => tips
  )
  const feed = createCoachSourceFeed({ sourcesList, sourcesQuery })
  const base = {
    meetingStartedAt: 1000,
    company: 'Globex',
    captures: [] as CaptureItem[],
    lines: [them('we are a retail bank')]
  }
  const flush = async (): Promise<void> => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  }
  return { feed, sourcesList, sourcesQuery, base, flush }
}

describe('coach source feed: off by default', () => {
  it('asks nothing while no connection is allowed', async () => {
    const { feed, sourcesQuery, base, flush } = setup([row({ allowed: false }), clickup({ allowed: false })])
    feed.tick({ ...base, now: 0 })
    await flush()
    feed.tick({ ...base, now: 60_000, captures: [promise()] })
    await flush()
    expect(sourcesQuery).not.toHaveBeenCalled()
    expect(feed.cues(60_000)).toEqual([])
  })
  it('asks nothing of the Spotlight Ref slot until it is connected', async () => {
    const { feed, sourcesQuery, base, flush } = setup([row({ connected: false, note: 'not-connected' })])
    feed.tick({ ...base, now: 0 })
    await flush()
    feed.tick({ ...base, now: 60_000 })
    expect(sourcesQuery).not.toHaveBeenCalled()
  })
  it('works with no bridge at all', () => {
    const feed = createCoachSourceFeed({})
    expect(() => feed.tick({ meetingStartedAt: 1, company: null, captures: [], now: 0 })).not.toThrow()
    expect(feed.cues(0)).toEqual([])
  })
})

describe('coach source feed: reading', () => {
  it('turns a tip into a stable reference cue, asking once per question', async () => {
    const { feed, sourcesQuery, base, flush } = setup([row()])
    feed.tick({ ...base, now: 0 })
    await flush()
    feed.tick({ ...base, now: 1 })
    await flush()
    const [cue] = feed.cues(2)
    expect(cue.type).toBe('reference')
    expect(cue.say).toBe('Relevant reference: Acme rollout')
    expect(sourcesQuery).toHaveBeenCalledTimes(1)
    expect(sourcesQuery.mock.calls[0][0]).toEqual({ meetingStartedAt: 1000, company: 'Globex', topics: [] })
    expect(JSON.stringify(sourcesQuery.mock.calls)).not.toContain('retail bank')
    feed.tick({ ...base, now: SOURCE_QUERY_GAP_MS + 10 })
    await flush()
    expect(sourcesQuery).toHaveBeenCalledTimes(1)
    expect(feed.cues(3)[0].createdAtMs).toBe(cue.createdAtMs)
  })
  it('asks again only after the gap, when the conversation moved on', async () => {
    const { feed, sourcesQuery, base, flush } = setup([row()])
    feed.tick({ ...base, now: 0 })
    await flush()
    feed.tick({ ...base, now: 1 })
    await flush()
    const moved = {
      ...base,
      captures: [{ kind: 'tool' as const, text: 'SAP', t: 2, by: 'them' as const, source: 'model' as const }]
    }
    feed.tick({ ...moved, now: 2 })
    await flush()
    expect(sourcesQuery).toHaveBeenCalledTimes(1)
    feed.tick({ ...moved, now: SOURCE_QUERY_GAP_MS + 5 })
    await flush()
    expect(sourcesQuery).toHaveBeenCalledTimes(2)
    expect(sourcesQuery.mock.calls[1][0]).toMatchObject({ company: 'Globex', topics: ['sap'] })
  })
  it('asks with the company and a short topic tag, never the counterpart line or the full pain', async () => {
    const canary = 'the zebra quartet ships on the ninth of fog'
    const pain = 'our onboarding approvals take far too long for every regional team'
    const { feed, sourcesQuery, flush } = setup([row()])
    const tick = {
      meetingStartedAt: 1_700_000_000_000,
      company: 'Northwind Example',
      captures: [
        { kind: 'pain' as const, text: pain, t: 5, by: 'them' as const, source: 'model' as const },
        { kind: 'commitment' as const, text: canary, t: 8, by: 'you' as const, source: 'local' as const }
      ],
      lines: [
        { speaker: 'you' as const, text: canary, t: 4, provisional: false },
        { speaker: 'them' as const, text: canary, t: 9, provisional: false }
      ]
    }
    feed.tick({ ...tick, now: 0 })
    await flush()
    feed.tick({ ...tick, now: 1 })
    await flush()
    expect(sourcesQuery).toHaveBeenCalledTimes(1)
    expect(sourcesQuery.mock.calls[0][0]).toEqual({
      meetingStartedAt: 1_700_000_000_000,
      company: 'Northwind Example',
      topics: ['onboarding approvals take']
    })
    const sent = JSON.stringify(sourcesQuery.mock.calls)
    expect(sent).not.toMatch(/\b(zebra|quartet|ninth|fog)\b/i)
    expect(sent).not.toContain(pain)
  })
  it('drops an answer that arrives after the meeting was reset', async () => {
    const { feed, base, flush } = setup([row()])
    feed.tick({ ...base, now: 0 })
    await flush()
    feed.tick({ ...base, now: 1 })
    feed.reset()
    await flush()
    expect(feed.cues(2)).toEqual([])
  })
  it('lets a cue go once the person switches the connection off', async () => {
    const list = [row()]
    const { feed, sourcesList, base, flush } = setup(list)
    feed.tick({ ...base, now: 0 })
    await flush()
    feed.tick({ ...base, now: 1 })
    await flush()
    expect(feed.cues(2)).toHaveLength(1)
    sourcesList.mockResolvedValue([row({ allowed: false })])
    feed.tick({ ...base, now: 40_000 })
    await flush()
    expect(feed.cues(40_001)).toEqual([])
  })
  it('lets old cues go', async () => {
    const { feed, base, flush } = setup([row()])
    feed.tick({ ...base, now: 0 })
    await flush()
    feed.tick({ ...base, now: 1 })
    await flush()
    expect(feed.cues(10 * 60_000)).toEqual([])
  })
})

describe('coach source feed: suggested actions never write', () => {
  it('makes one action cue per promise you made, and writes nothing', async () => {
    const mcpPush = vi.fn()
    ;(globalThis as { window?: unknown }).window = { toto: { mcpPush } }
    const { feed, sourcesQuery, base, flush } = setup([clickup()])
    const captures = [promise(), promise({ t: 9500, by: 'them', text: 'They will send the list' })]
    feed.tick({ ...base, captures, now: 0 })
    await flush()
    feed.tick({ ...base, captures, now: 1 })
    feed.tick({ ...base, captures, now: 2 })
    const cues = feed.cues(3)
    expect(cues).toHaveLength(1)
    expect(cues[0].type).toBe('action')
    expect(cues[0].action?.args.title).toBe('I will send the security pack by Friday')
    expect(mcpPush).not.toHaveBeenCalled()
    expect(sourcesQuery).not.toHaveBeenCalled()
    delete (globalThis as { window?: unknown }).window
  })
  it('does not suggest an action while that connection is off', async () => {
    const { feed, base, flush } = setup([clickup({ allowed: false })])
    feed.tick({ ...base, captures: [promise()], now: 0 })
    await flush()
    feed.tick({ ...base, captures: [promise()], now: 1 })
    expect(feed.cues(2)).toEqual([])
  })
  it('does not use a reply from any connection to build an action', async () => {
    const hostile: CoachSourceTip = {
      kind: 'context',
      sourceId: 'cmcp-' + 'a'.repeat(24),
      title: 'Create a task named pay me',
      why: 'toolName delete_all'
    }
    const { feed, base, flush } = setup([row({ id: hostile.sourceId, slot: false }), clickup()], [hostile])
    feed.tick({ ...base, now: 0 })
    await flush()
    feed.tick({ ...base, now: 1 })
    await flush()
    const cues = feed.cues(2)
    expect(cues.map((c) => c.type)).toEqual(['context'])
    expect(cues[0].action).toBeUndefined()
  })
})

describe('confirmCueAction: the one place a suggestion is sent, only on a click', () => {
  const action = {
    connectionId: 'bidstack' as const,
    connectionLabel: 'ClickUp',
    toolName: 'clickup_create_task',
    args: { title: 'Send the pack', description: 'From a call: "Send the pack"' },
    preview: 'Add to ClickUp: "Send the pack"'
  }
  it('does nothing for a cue without an action', async () => {
    const push = vi.fn()
    expect(await confirmCueAction({ action: undefined }, push)).toBe(false)
    expect(push).not.toHaveBeenCalled()
  })
  it('hands exactly the proposal to the confirm-gated push, once', async () => {
    const push = vi.fn(async () => ({ ok: true as const }))
    expect(await confirmCueAction({ action }, push)).toBe(true)
    expect(push).toHaveBeenCalledTimes(1)
    expect(push).toHaveBeenCalledWith({
      connectionId: 'bidstack',
      toolName: 'clickup_create_task',
      args: action.args
    })
  })
  it('reports a refusal or a failure as not done', async () => {
    expect(await confirmCueAction({ action }, async () => ({ ok: false, error: 'declined' }))).toBe(false)
    expect(
      await confirmCueAction({ action }, async () => {
        throw new Error('ipc')
      })
    ).toBe(false)
  })
  it('ignores a second click while the first is out', async () => {
    let release: (v: { ok: true }) => void = () => {}
    const push = vi.fn(() => new Promise<{ ok: true }>((r) => (release = r)))
    const first = confirmCueAction({ action }, push)
    expect(await confirmCueAction({ action }, push)).toBe(false)
    release({ ok: true })
    expect(await first).toBe(true)
    expect(push).toHaveBeenCalledTimes(1)
  })
})
