import { describe, expect, it, vi } from 'vitest'
import { SPEAKER_IDENTITY_IPC } from '../shared/speaker-identity-ipc'
import { createSpeakerIdentityPreloadApi } from './speaker-identity'

describe('speaker identity preload bridge', () => {
  it('sends each call to its own channel with the payload main expects', async () => {
    const invoke = vi.fn(async () => ({ ok: true }))
    const api = createSpeakerIdentityPreloadApi({ invoke } as never)
    const scope = { kind: 'live', startedAt: 1_700_000_000_000 } as const
    const request = { scope, from: 'Speaker 1', to: 'Jane Doe', remember: true }

    await api.renameSpeaker(request)
    await api.getSpeakerSuggestions(scope)
    await api.getSpeakerProfiles()
    await api.deleteSpeakerProfile('Jane Doe')
    await api.forgetAllSpeakerProfiles()

    expect(invoke.mock.calls).toEqual([
      [SPEAKER_IDENTITY_IPC.rename, request],
      [SPEAKER_IDENTITY_IPC.suggestions, { scope }],
      [SPEAKER_IDENTITY_IPC.profiles],
      [SPEAKER_IDENTITY_IPC.deleteProfile, { name: 'Jane Doe' }],
      [SPEAKER_IDENTITY_IPC.forgetAll]
    ])
  })
})
