import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_MEETING_DETECTION_CONFIG, MEETING_WORKFLOWS_IPC } from '@shared/meeting-workflows'
import { createNextWavePreloadApi } from './next-wave'

describe('createNextWavePreloadApi meetingWorkflows unwrapping', () => {
  it('unwraps updateDetectionConfig, saveRecapTemplate, saveAutoFilingRule, and createVoiceMemo IPC envelopes', async () => {
    const updatedCfg = { ...DEFAULT_MEETING_DETECTION_CONFIG, autoDetectCalls: true, smartAutoStop: true }
    const invoke = vi.fn(async (channel: string) => {
      switch (channel) {
        case MEETING_WORKFLOWS_IPC.updateDetectionConfig:
          return { ok: true, config: updatedCfg }
        case MEETING_WORKFLOWS_IPC.saveRecapTemplate:
          return { ok: true, template: { id: 't1', name: 'Exec', description: '', sections: ['Summary'], matchKeywords: [] } }
        case MEETING_WORKFLOWS_IPC.saveAutoFilingRule:
          return { ok: true, rule: { id: 'r1', matchType: 'company', pattern: 'Acme', targetFolder: 'Acme', tags: [], enabled: true } }
        case MEETING_WORKFLOWS_IPC.createVoiceMemo:
          return { ok: true, memo: { id: 'm1', title: 'Note', transcript: 'Hi', createdAt: '2026-12-14', durationSec: 3, source: 'desktop', tags: [] } }
        default:
          return null
      }
    })

    const api = createNextWavePreloadApi({ invoke } as never)
    const cfg = await api.meetingWorkflows.updateDetectionConfig({ autoDetectCalls: true })
    expect(cfg).toEqual(updatedCfg)
    expect(cfg.autoDetectCalls).toBe(true)
    expect(cfg.smartAutoStop).toBe(true)

    const tpl = await api.meetingWorkflows.saveRecapTemplate({
      name: 'Exec',
      description: '',
      sections: ['Summary'],
      matchKeywords: []
    })
    expect(tpl?.id).toBe('t1')

    const rule = await api.meetingWorkflows.saveAutoFilingRule({
      matchType: 'company',
      pattern: 'Acme',
      targetFolder: 'Acme',
      tags: [],
      enabled: true
    })
    expect(rule?.id).toBe('r1')

    const memo = await api.meetingWorkflows.createVoiceMemo({
      title: 'Note',
      transcript: 'Hi',
      durationSec: 3,
      source: 'desktop',
      tags: []
    })
    expect(memo?.id).toBe('m1')
  })
})
