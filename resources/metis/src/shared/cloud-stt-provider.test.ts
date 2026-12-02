import { describe, expect, it } from 'vitest'
import { resolveEnterpriseLiveProfile } from './enterprise-live-profile'
import {
  DEFAULT_CLOUD_ONLY_STT_PROVIDER,
  effectiveCloudSttProvider,
  enforceSttPolicy,
  resolveCloudSttProvider,
  shouldUseCloudSttEngine
} from './cloud-stt-provider'
import type { ModelPolicyDocument } from './model-policy'

describe('resolveCloudSttProvider', () => {
  it('accepts approved ids only', () => {
    expect(resolveCloudSttProvider('cloudflare-nova3')).toBe('cloudflare-nova3')
    expect(resolveCloudSttProvider('soniox')).toBe('unconfigured')
    expect(resolveCloudSttProvider('Soniox')).toBe('unconfigured')
    expect(resolveCloudSttProvider('whisper')).toBe('unconfigured')
    expect(resolveCloudSttProvider(undefined)).toBe('unconfigured')
    expect(resolveCloudSttProvider(null)).toBe('unconfigured')
    expect(resolveCloudSttProvider('')).toBe('unconfigured')
  })
})

describe('effectiveCloudSttProvider', () => {
  const cloud = resolveEnterpriseLiveProfile({
    managed: true,
    inferenceMode: 'cloud-only',
    summaryOnly: true
  })
  const legacy = resolveEnterpriseLiveProfile({})

  it('defaults CLOUD_ONLY unconfigured to Nova-3', () => {
    expect(effectiveCloudSttProvider(cloud, 'unconfigured')).toBe(DEFAULT_CLOUD_ONLY_STT_PROVIDER)
    expect(effectiveCloudSttProvider(cloud, undefined)).toBe('cloudflare-nova3')
  })

  it('a retired choice on a cloud-only profile uses Nova-3, and on a legacy profile stays off', () => {
    expect(effectiveCloudSttProvider(cloud, 'soniox')).toBe('cloudflare-nova3')
    expect(effectiveCloudSttProvider(legacy, 'soniox')).toBe('unconfigured')
  })

  it('does not invent a cloud default for legacy profiles', () => {
    expect(effectiveCloudSttProvider(legacy, 'unconfigured')).toBe('unconfigured')
  })
})

describe('enforceSttPolicy (M2-0412)', () => {
  const entry = (provider: string, fallbacks: { provider: string; model: string }[] = []) => ({
    provider,
    model: 'm',
    fallbacks
  })
  const policyWithStt = (stt: ReturnType<typeof entry>): ModelPolicyDocument => ({
    version: 1,
    updatedAt: 1,
    updatedBy: 'owner@example.test',
    localSpeechPack: 'offered',
    capabilities: {
      askChat: entry('anthropic'),
      commandAgent: entry('anthropic'),
      recap: entry('anthropic'),
      stt,
      tts: entry('anthropic'),
      embeddings: entry('anthropic'),
      localModel: entry('local')
    }
  })

  it('leaves the choice alone when there is no policy', () => {
    expect(enforceSttPolicy(null, 'cloudflare-nova3')).toBe('cloudflare-nova3')
  })

  it('keeps nova when the policy names nova', () => {
    expect(enforceSttPolicy(policyWithStt(entry('cloudflare-nova3')), 'cloudflare-nova3')).toBe('cloudflare-nova3')
  })

  it('does not start nova when the policy names only a retired provider', () => {
    expect(enforceSttPolicy(policyWithStt(entry('soniox')), 'cloudflare-nova3')).toBe('unconfigured')
  })

  it('keeps a user choice the policy permits as primary or fallback', () => {
    const policy = policyWithStt(entry('cloudflare-nova3', [{ provider: 'deepgram-nova3', model: 'm' }]))
    expect(enforceSttPolicy(policy, 'cloudflare-nova3')).toBe('cloudflare-nova3')
  })

  it('refuses (unconfigured) when the policy names a provider this app cannot start', () => {
    expect(enforceSttPolicy(policyWithStt(entry('some-other-stt')), 'cloudflare-nova3')).toBe('unconfigured')
  })

  it('never turns cloud speech on by itself', () => {
    expect(enforceSttPolicy(policyWithStt(entry('cloudflare-nova3')), 'unconfigured')).toBe('unconfigured')
  })
})

describe('shouldUseCloudSttEngine', () => {
  it('is true only for managed cloud-only', () => {
    expect(
      shouldUseCloudSttEngine(
        { managed: true, inferenceMode: 'cloud-only', summaryOnly: false },
        'unconfigured'
      )
    ).toBe(true)
    expect(shouldUseCloudSttEngine({}, 'cloudflare-nova3')).toBe(false)
  })
})
