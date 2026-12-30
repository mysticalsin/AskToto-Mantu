import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_MEETING_DETECTION_CONFIG,
  MEETING_WORKFLOWS_IPC,
  type MeetingDetectionConfig
} from '@shared/meeting-workflows'
import { BUILT_IN_RECAP_TEMPLATES } from '../features/meetings/recap-templates'
import { registerMeetingWorkflowsIpc } from './meeting-workflows-ipc'
import { SenderRefusal, type AuthorizeSender } from './sender-auth'

function buildHarness(options: { signedIn?: boolean; refuse?: boolean } = {}) {
  const handlers = new Map<string, (event: unknown, raw?: unknown) => Promise<unknown>>()
  const surfaces: Array<{ surface: string; requireOwner: boolean; allowedFrames: string }> = []
  let config: MeetingDetectionConfig = { ...DEFAULT_MEETING_DETECTION_CONFIG }

  const authorizeSender = ((_event: unknown, o: { surface: string; requireOwner: boolean; allowedFrames: string }) => {
    surfaces.push(o)
    if (options.refuse) throw new SenderRefusal('wrong-window', o.surface)
    return null
  }) as unknown as AuthorizeSender

  const detector = { dismiss: vi.fn() }
  const templates = {
    list: vi.fn(async () => [...BUILT_IN_RECAP_TEMPLATES]),
    save: vi.fn(async (input) => ({
      id: 'custom-1',
      builtIn: false,
      description: input.description ?? '',
      matchKeywords: input.matchKeywords ?? [],
      name: input.name,
      sections: input.sections
    })),
    remove: vi.fn(async () => true),
    match: vi.fn(async () => BUILT_IN_RECAP_TEMPLATES[2]),
    choose: vi.fn(async () => null),
    chosen: vi.fn(async () => null)
  }
  const autoFiler = {
    list: vi.fn(async () => []),
    save: vi.fn(async (input) => ({
      id: 'rule-1',
      matchType: input.matchType,
      pattern: input.pattern,
      targetFolder: input.targetFolder,
      tags: input.tags ?? [],
      enabled: input.enabled ?? true
    })),
    remove: vi.fn(async () => true),
    resolve: vi.fn(async () => ({
      matched: true,
      rule: null,
      targetFolder: 'Clients/Acme',
      tags: ['acme']
    }))
  }
  const continueMeeting = vi.fn(async () => ({
    document: 'updated',
    segmentNumber: 2,
    totalDurationMin: 40
  }))
  const saveScratchpadNotes = vi.fn(async () => 'updated')
  const voiceMemos = {
    create: vi.fn(async (input) => ({
      id: 'memo-1',
      createdAt: '2026-12-08T10:00:00Z',
      durationSec: input.durationSec ?? 0,
      transcript: input.transcript,
      title: input.title ?? 'Quick memo',
      source: input.source ?? 'desktop',
      tags: input.tags ?? []
    })),
    list: vi.fn(async () => [
      {
        id: 'memo-1',
        createdAt: '2026-12-08T10:00:00Z',
        durationSec: 10,
        transcript: 'Check Q4 numbers',
        title: 'Q4 memo',
        source: 'desktop' as const,
        tags: []
      }
    ]),
    delete: vi.fn(async () => true),
    search: vi.fn(async () => [])
  }
  const getDigestSources = vi.fn(async () => ({
    meetings: [
      {
        id: 'm1',
        title: 'Standup',
        timestamp: '2026-12-08T09:00:00Z',
        text: 'Daily status sync.'
      }
    ],
    dictations: []
  }))

  registerMeetingWorkflowsIpc({
    ipcMain: { handle: (channel: string, fn: never) => void handlers.set(channel, fn) },
    authorizeSender,
    requireAuth: () => options.signedIn ?? true,
    getDetectionConfig: () => config,
    updateDetectionConfig: (patch) => {
      config = { ...config, ...patch }
      return config
    },
    detector,
    templates,
    autoFiler,
    continueMeeting,
    saveScratchpadNotes,
    voiceMemos,
    getDigestSources
  })

  return {
    handlers,
    surfaces,
    detector,
    templates,
    autoFiler,
    continueMeeting,
    saveScratchpadNotes,
    voiceMemos,
    getDigestSources,
    call: (channel: string, raw?: unknown) => handlers.get(channel)!({}, raw)
  }
}

describe('meeting-workflows-ipc', () => {
  it('registers all Track C channels behind the main-window top-frame sender gate', async () => {
    const h = buildHarness()
    expect([...h.handlers.keys()].sort()).toEqual(Object.values(MEETING_WORKFLOWS_IPC).sort())

    const updated = await h.call(MEETING_WORKFLOWS_IPC.updateDetectionConfig, {
      autoDetectCalls: true,
      silenceStopMinutes: 20
    })
    expect(updated).toMatchObject({
      ok: true,
      config: { autoDetectCalls: true, smartAutoStop: true, silenceStopMinutes: 20 }
    })

    // Regression: patching a single toggle must never overwrite sibling fields with Zod defaults.
    const toggledStop = await h.call(MEETING_WORKFLOWS_IPC.updateDetectionConfig, {
      smartAutoStop: false
    })
    expect(toggledStop).toMatchObject({
      ok: true,
      config: { autoDetectCalls: true, smartAutoStop: false, silenceStopMinutes: 20 }
    })

    const digest = await h.call(MEETING_WORKFLOWS_IPC.getDailyDigest, { date: '2026-12-08' })
    expect(digest).toMatchObject({ date: '2026-12-08', meetingCount: 1, memoCount: 1 })

    for (const s of h.surfaces) {
      expect(s).toMatchObject({ requireOwner: false, allowedFrames: 'main-window-top' })
    }
  })

  it('fails the digest while the saved meetings cannot be read, so the screen offers to try again', async () => {
    const h = buildHarness()
    h.getDigestSources.mockRejectedValueOnce(new Error('The meetings folder did not answer.'))
    await expect(h.call(MEETING_WORKFLOWS_IPC.getDailyDigest, {})).rejects.toThrow('did not answer')
    expect(await h.call(MEETING_WORKFLOWS_IPC.getDailyDigest, { date: '2026-12-08' })).toMatchObject({
      meetingCount: 1
    })
  })

  it('shows the meetings of the day while the voice memos cannot be opened', async () => {
    const h = buildHarness()
    h.voiceMemos.list.mockRejectedValueOnce(new Error('The memo file cannot be opened.'))
    expect(await h.call(MEETING_WORKFLOWS_IPC.getDailyDigest, { date: '2026-12-08' })).toMatchObject({
      meetingCount: 1,
      memoCount: 0
    })
  })

  it('refuses unauthorized senders on every channel before touching stores', async () => {
    const h = buildHarness({ refuse: true })
    for (const channel of Object.values(MEETING_WORKFLOWS_IPC)) {
      await expect(h.call(channel, {})).rejects.toBeInstanceOf(SenderRefusal)
    }
    expect(h.detector.dismiss).not.toHaveBeenCalled()
    expect(h.templates.list).not.toHaveBeenCalled()
    expect(h.voiceMemos.list).not.toHaveBeenCalled()
  })

  it('rejects invalid payloads and signed-out callers safely', async () => {
    const h = buildHarness()
    expect(await h.call(MEETING_WORKFLOWS_IPC.updateDetectionConfig, { silenceStopMinutes: 999 })).toMatchObject({
      ok: false
    })
    expect(await h.call(MEETING_WORKFLOWS_IPC.createVoiceMemo, { transcript: '' })).toEqual({
      ok: false
    })
    expect(
      await h.call(MEETING_WORKFLOWS_IPC.saveAutoFilingRule, {
        matchType: 'invalid',
        pattern: 'x',
        targetFolder: 'y'
      })
    ).toEqual({ ok: false })

    const signedOut = buildHarness({ signedIn: false })
    expect(await signedOut.call(MEETING_WORKFLOWS_IPC.listRecapTemplates)).toEqual([])
    expect(
      await signedOut.call(MEETING_WORKFLOWS_IPC.saveScratchpadNotes, {
        filePath: '/tmp/a.md',
        notes: ['Note']
      })
    ).toEqual({ ok: false })
  })
})
