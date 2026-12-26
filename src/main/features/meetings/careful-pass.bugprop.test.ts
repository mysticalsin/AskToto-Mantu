// A partial careful pass must not delete the audio spool (0ac9f8f674).
import type { TranscriptLine } from '@shared/transcript-line'
import fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'
import type { PowerSnapshot } from '../../careful-pass-runner'
import { createCarefulPassService, type CarefulPassServiceDeps } from './careful-pass-service'

const SEED = 20261129
const SR = 16_000
const START = 1_800_000_000_000
const AC: PowerSnapshot = { onBattery: false }

function bursts(): Float32Array {
  const out = new Float32Array(Math.round(12 * SR))
  for (const from of [0.5, 5, 9.5]) {
    for (let i = Math.round(from * SR); i < Math.round((from + 2.5) * SR); i++) {
      const t = i / SR
      out[i] = 0.3 * Math.sin(2 * Math.PI * 220 * t)
    }
  }
  return out
}

function harness(): { deps: CarefulPassServiceDeps; purged: string[] } {
  const purged: string[] = []
  const stored: TranscriptLine[] = [{ speaker: 'them', text: 'synthetic', t: START + 3_200 }]
  const deps: CarefulPassServiceDeps = {
    spool: {
      finish: vi.fn(async () => ({ samples: { you: 0, them: 12 * SR }, limited: false })),
      info: vi.fn(async () => ({ samples: { you: 0, them: 12 * SR }, limited: false })),
      read: vi.fn(async function* (_startedAt: number, channel: 'you' | 'them') {
        if (channel === 'you') return
        yield { startMs: START, pcm: bursts() }
      }),
      purge: vi.fn(async (_startedAt: number, reason: string) => {
        purged.push(reason)
      }),
      activeMeetings: () => [],
      enabled: () => true
    },
    readMeeting: async () => ({ ok: true, lines: stored }),
    writeLines: async () => true,
    transcribe: async () => 'synthetic',
    clean: (text) => text,
    modelReady: async () => true,
    readPower: async () => AC,
    sleep: async () => undefined,
    yieldToUi: async () => undefined
  }
  return { deps, purged }
}

describe('a partial careful pass keeps the spool (0ac9f8f674)', () => {
  it('deletes the audio only when every window decoded', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.boolean(), { minLength: 3, maxLength: 3 }), async (fail) => {
        const h = harness()
        let n = 0
        let service!: ReturnType<typeof createCarefulPassService>
        service = createCarefulPassService({
          ...h.deps,
          transcribe: async () => {
            n += 1
            if (fail[n - 1]) throw new Error('decode failed')
            return 'synthetic'
          },
          sleep: async () => {
            service.cancel('synthetic.md')
          }
        })
        await service.schedule(START, 'synthetic.md')
        await service.idle()
        if (fail.some(Boolean)) expect(h.purged).not.toContain('pass-complete')
        else expect(h.purged).toEqual(['pass-complete'])
      }),
      { seed: SEED, numRuns: 24 }
    )
  })

  it('a failed save keeps the audio through the retry cap', async () => {
    const h = harness()
    h.deps.writeLines = async () => false
    const service = createCarefulPassService(h.deps)
    await service.schedule(START, 'synthetic.md')
    await service.idle()
    expect(h.purged).not.toContain('pass-complete')
  })
})
