import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../src/test-helpers/module-source'
import { RATE_LIMITS, rateBucketFor } from './rate-buckets'

describe('device rate buckets', () => {
  it('keeps the existing buckets and adds feedback at 5 per window', () => {
    expect(rateBucketFor('/v1/heartbeat')).toEqual({ key: 'heartbeat', max: 5 })
    expect(rateBucketFor('/v1/ingest')).toEqual({ key: 'ingest', max: 60 })
    expect(rateBucketFor('/v1/use')).toEqual({ key: 'use', max: 120 })
    expect(rateBucketFor('/v1/ask')).toEqual({ key: 'ask', max: 120 })
    expect(rateBucketFor('/v1/skills/manifest')).toEqual({ key: 'manifest', max: 5 })
    expect(rateBucketFor('/v1/integrations')).toEqual({ key: 'integrations', max: 10 })
    expect(rateBucketFor('/v1/model-policy')).toEqual({ key: 'modelPolicy', max: 10 })
    expect(rateBucketFor('/v1/brain-policy')).toEqual({ key: 'brainPolicy', max: 10 })
    expect(rateBucketFor('/v1/feedback')).toEqual({ key: 'feedback', max: 5 })
    expect(RATE_LIMITS.feedback).toBe(5)
    expect(rateBucketFor('/v1/unknown')).toBeNull()
  })

  it('index.ts dispatches feedback and is shorter than the 988-line head', () => {
    const index = readModuleSource(__dirname, './index')
    const lines = index.text.split('\n').length
    expect(lines).toBeLessThan(988)
    expect(index.text).toContain("from './rate-buckets'")
    expect(index.text).toContain("pathname === '/v1/feedback'")
    expect(index.text).not.toContain('const RATE_LIMITS')
    expect(index.text).not.toContain('function rateBucketFor')
    expect(index.text).not.toContain('<'.repeat(7))
    const buckets = readModuleSource(__dirname, './rate-buckets')
    expect(buckets.text).not.toContain('/v1/' + 'meetings/intent')
  })
})
