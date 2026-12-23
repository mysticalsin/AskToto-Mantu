import { beforeEach, describe, expect, it, vi } from 'vitest'

const facts = vi.hoisted(() => ({
  cached: 'offered',
  status: 'unverified' as 'unverified' | 'unmanaged' | 'unconfigured' | 'managed',
  verifiedSpeechPack: undefined as 'blocked' | undefined,
  managed: false,
  refresh: vi.fn(async () => ({ changed: false, ok: false }))
}))

vi.mock('./store', () => ({
  getAdminLocalSpeechPackPolicy: () => null,
  getSettings: () => ({
    operatorUrl: 'https://operator.example.test',
    enterpriseLive: { managed: facts.managed, inferenceMode: 'legacy', summaryOnly: false }
  })
}))
vi.mock('./model-policy-client', () => ({
  resolveLocalSpeechPackPolicy: () => facts.cached,
  getSpeechPolicyAuthorityStatus: () => ({
    status: facts.status,
    identity: 'test',
    policy: { localSpeechPack: facts.verifiedSpeechPack }
  }),
  refreshModelPolicyChecked: facts.refresh
}))

import {
  SPEECH_DOWNLOADS_BLOCKED,
  SPEECH_POLICY_UNVERIFIED,
  speechDownloadsBlocked,
  speechDownloadsBlockedNow
} from './speech-downloads-blocked'

describe('when a speech model may be downloaded', () => {
  beforeEach(() => {
    facts.cached = 'offered'
    facts.status = 'unverified'
    facts.verifiedSpeechPack = undefined
    facts.managed = false
    facts.refresh.mockClear()
  })

  it('not while the company policy cannot be verified, and the person is told that', () => {
    expect(speechDownloadsBlocked()).toBe(SPEECH_POLICY_UNVERIFIED)
  })

  it('asks for the policy again before it refuses', async () => {
    facts.refresh.mockImplementationOnce(async () => {
      facts.status = 'unmanaged'
      return { changed: true, ok: true }
    })
    expect(await speechDownloadsBlockedNow()).toBe(false)
    expect(facts.refresh).toHaveBeenCalledTimes(1)
  })

  it('stays refused when the policy still cannot be had', async () => {
    facts.refresh.mockImplementationOnce(async () => {
      throw new Error('offline')
    })
    expect(await speechDownloadsBlockedNow()).toBe(SPEECH_POLICY_UNVERIFIED)
  })

  it('follows the company setting alone when the company has no policy service', () => {
    facts.status = 'unconfigured'
    facts.managed = true
    expect(speechDownloadsBlocked()).toBe(false)
    facts.cached = 'blocked'
    expect(speechDownloadsBlocked()).toBe(SPEECH_DOWNLOADS_BLOCKED)
  })

  it('obeys the verified policy when the applied copy is an older one', () => {
    facts.status = 'managed'
    facts.verifiedSpeechPack = 'blocked'
    expect(speechDownloadsBlocked()).toBe(SPEECH_DOWNLOADS_BLOCKED)
  })

  it('says the organization turned it off when the known policy says so', () => {
    facts.cached = 'blocked'
    expect(speechDownloadsBlocked()).toBe(SPEECH_DOWNLOADS_BLOCKED)
  })
})
