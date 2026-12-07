import { describe, expect, it, vi } from 'vitest'
import { AI_CLIS_IPC } from '../shared/ai-clis'
import { createAiClisPreloadApi } from './ai-clis'

describe('AI CLIs preload bridge', () => {
  it('invokes exactly the shared channel names, with no argument the renderer could use to name a binary', async () => {
    const invoke = vi.fn(async () => [])
    const api = createAiClisPreloadApi({ invoke })
    await api.aiClisDetect()
    await api.aiClisConnect()
    expect(invoke.mock.calls).toEqual([[AI_CLIS_IPC.detect], [AI_CLIS_IPC.connect]])
  })
})
