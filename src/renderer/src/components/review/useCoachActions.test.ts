import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountComponent, type Mounted } from '../../test-helpers/hook-runtime'
import { useCoachActions, type CoachActions } from './useCoachActions'
import { savedLinesChanged } from './useReviewLines'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

interface Input {
  savedPath: string | null
  startedAt: number
}
let latest: CoachActions
const Harness = (input: Input): null => {
  latest = useCoachActions(input)
  return null
}

let status: { signedIn: boolean; canDraft: boolean; canEvent: boolean }
let outlookCreateDraft: ReturnType<typeof vi.fn>
let edit: ReturnType<typeof vi.fn>
let mounted: Mounted<Input> | null
let counter = 0

async function start(over: Partial<Input> = {}): Promise<Mounted<Input>> {
  counter += 1
  mounted = mountComponent(Harness, {
    savedPath: `/meetings/call-${counter}.md`,
    startedAt: 1_700_000_000_000,
    ...over
  })
  await mounted.settle()
  return mounted
}

beforeEach(() => {
  status = { signedIn: true, canDraft: true, canEvent: false }
  outlookCreateDraft = vi.fn(async () => ({ ok: true }))
  edit = vi.fn(async () => ({ ok: true }))
  vi.stubGlobal('window', {
    toto: { outlookWriteStatus: async () => status, outlookCreateDraft, meetingRecord: { edit } }
  })
  mounted = null
})
afterEach(() => {
  mounted?.unmount()
  vi.unstubAllGlobals()
})

const PAYLOAD = { subject: 'Follow-up: Weekly sync', body: 'Following our call.' }

describe('useCoachActions drafting', () => {
  it('can draft only when Outlook is signed in with draft permission', async () => {
    await start()
    expect(latest.canDraftEmail).toBe(true)
    mounted?.unmount()
    status = { signedIn: true, canDraft: false, canEvent: false }
    await start()
    expect(latest.canDraftEmail).toBe(false)
  })

  it('creates one Outlook draft with the payload and reports ok', async () => {
    await start()
    await expect(latest.onDraftEmail(PAYLOAD)).resolves.toEqual({ ok: true })
    expect(outlookCreateDraft).toHaveBeenCalledTimes(1)
    expect(outlookCreateDraft).toHaveBeenCalledWith(PAYLOAD)
  })

  it('does not create the same draft twice', async () => {
    await start()
    await latest.onDraftEmail(PAYLOAD)
    await expect(latest.onDraftEmail(PAYLOAD)).resolves.toEqual({ ok: true })
    expect(outlookCreateDraft).toHaveBeenCalledTimes(1)
  })

  it('passes the reason through when Outlook refuses', async () => {
    outlookCreateDraft.mockResolvedValueOnce({ ok: false, error: 'Outlook said no.' })
    await start()
    await expect(latest.onDraftEmail(PAYLOAD)).resolves.toEqual({ ok: false, error: 'Outlook said no.' })
  })

  it('never calls Outlook when drafting is not allowed', async () => {
    status = { signedIn: false, canDraft: false, canEvent: false }
    await start()
    const result = await latest.onDraftEmail(PAYLOAD)
    expect(result.ok).toBe(false)
    expect(result.error).toBeTruthy()
    expect(outlookCreateDraft).not.toHaveBeenCalled()
  })
})

describe('useCoachActions saving', () => {
  const ITEM = { text: "I'll send the deck by Friday.", owner: 'You', dueText: 'by Friday' }

  it('adds an action to the saved meeting record by file name', async () => {
    await start({ savedPath: '/meetings/2026-11-18-weekly.md' })
    await expect(latest.onSaveAction(ITEM)).resolves.toBe(true)
    expect(edit).toHaveBeenCalledTimes(1)
    expect(edit).toHaveBeenCalledWith({ file: '2026-11-18-weekly.md', op: 'add', kind: 'action', ...ITEM })
  })

  it('tells an open record panel to read the saved action', async () => {
    await start()
    const before = savedLinesChanged.get()
    await latest.onSaveAction(ITEM)
    expect(savedLinesChanged.get()).toBe(before + 1)
  })

  it('is false when the record refuses or the call fails', async () => {
    edit.mockResolvedValueOnce({ ok: false })
    await start()
    await expect(latest.onSaveAction(ITEM)).resolves.toBe(false)
    edit.mockRejectedValueOnce(new Error('boom'))
    await expect(latest.onSaveAction(ITEM)).resolves.toBe(false)
  })

  it('is false without calling the record when the meeting is not saved', async () => {
    await start({ savedPath: null })
    await expect(latest.onSaveAction(ITEM)).resolves.toBe(false)
    expect(edit).not.toHaveBeenCalled()
  })
})
