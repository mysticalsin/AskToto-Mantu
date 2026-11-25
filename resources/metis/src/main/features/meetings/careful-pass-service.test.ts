import { describe, expect, it, vi } from 'vitest'
import type { TranscriptLine } from '@shared/transcript-line'
import type { PowerSnapshot } from '../../careful-pass-runner'
import { createCarefulPassService, type CarefulPassServiceDeps } from './careful-pass-service'

const SR = 16_000
const START = 1_800_000_000_000
const AC: PowerSnapshot = { onBattery: false }

/** Three 3 s bursts of voiced-looking audio separated by 1.5 s of silence (the VAD cuts a window per burst). */
function bursts(): Float32Array {
  const out = new Float32Array(Math.round(12 * SR))
  for (const from of [0.5, 5, 9.5]) {
    for (let i = Math.round(from * SR); i < Math.round((from + 2.5) * SR); i++) {
      const t = i / SR
      out[i] = 0.3 * Math.sin(2 * Math.PI * 220 * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 4 * t))
    }
  }
  return out
}

interface Harness {
  deps: CarefulPassServiceDeps
  purged: string[]
  written: TranscriptLine[][]
  state: { live: boolean; power: PowerSnapshot; decodes: number; enabled: boolean }
}

function harness(over: Partial<CarefulPassServiceDeps> = {}, lines?: TranscriptLine[]): Harness {
  const purged: string[] = []
  const written: TranscriptLine[][] = []
  const state = { live: false, power: AC, decodes: 0, enabled: true }
  const stored: TranscriptLine[] = lines ?? [
    { speaker: 'them', text: 'live one', t: START + 3_200 },
    { speaker: 'you', text: 'live mine', t: START + 3_200 },
    { speaker: 'them', text: 'live two', t: START + 7_700 }
  ]
  const deps: CarefulPassServiceDeps = {
    spool: {
      finish: vi.fn(async () => ({ samples: { you: 12 * SR, them: 12 * SR }, limited: false })),
      info: vi.fn(async () => ({ samples: { you: 12 * SR, them: 12 * SR }, limited: false })),
      read: vi.fn(async function* () {
        yield { startMs: START, pcm: bursts() }
      }),
      purge: vi.fn(async (_startedAt: number, reason: string) => {
        purged.push(reason)
      }),
      activeMeetings: () => (state.live ? [START + 1] : []),
      enabled: () => state.enabled
    },
    readMeeting: async () => ({ ok: true, lines: stored }),
    writeLines: async (_file, next) => {
      written.push(next)
      return true
    },
    transcribe: async () => {
      state.decodes += 1
      return `improved ${state.decodes}`
    },
    clean: (text) => text,
    modelReady: async () => true,
    readPower: async () => state.power,
    sleep: async () => undefined,
    yieldToUi: async () => undefined,
    ...over
  }
  return { deps, purged, written, state }
}

describe('careful pass service', () => {
  it('improves the stored lines of each channel, deletes the audio and reports done', async () => {
    const h = harness()
    const service = createCarefulPassService(h.deps)
    await service.schedule(START, 'm.md')
    expect(service.status('m.md').state).toBe('queued')
    await service.idle()
    expect(service.status('m.md')).toMatchObject({ state: 'done', percent: 100, revision: 1 })
    expect(h.written).toHaveLength(1)
    const texts = h.written[0].map((l) => l.text)
    expect(texts.some((t) => t.startsWith('improved'))).toBe(true)
    expect(h.written[0].filter((l) => l.speaker === 'you').every((l) => l.text.startsWith('improved'))).toBe(true)
    expect(h.purged).toEqual(['pass-complete'])
  })

  it('shows progress while it runs', async () => {
    const seen: number[] = []
    const h = harness()
    const service = createCarefulPassService({
      ...h.deps,
      transcribe: async () => {
        seen.push(service.status('m.md').percent ?? -1)
        return 'x'
      }
    })
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(seen.length).toBeGreaterThan(2)
    expect(seen.some((p) => p > 0 && p < 100)).toBe(true)
    expect(seen).toEqual([...seen].sort((a, b) => a - b)) // never goes backwards
  })

  it('does nothing when no audio was spooled (setting off, cloud speech, older meeting)', async () => {
    const h = harness()
    h.deps.spool.finish = vi.fn(async () => null)
    const service = createCarefulPassService(h.deps)
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(service.status('m.md')).toEqual({ state: 'none' })
    expect(h.written).toHaveLength(0)
  })

  it('waits while another meeting is live, then runs', async () => {
    const h = harness()
    h.state.live = true
    const states: string[] = []
    const service = createCarefulPassService({
      ...h.deps,
      sleep: async () => {
        states.push(JSON.stringify(service.status('m.md')))
        h.state.live = false
      }
    })
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(states[0]).toContain('"waitingFor":"live-meeting"')
    expect(service.status('m.md').state).toBe('done')
  })

  it('waits for AC power on a low battery and while the machine is hot', async () => {
    const h = harness()
    h.state.power = { onBattery: true, batteryPercent: 12 }
    const reasons: Array<string | undefined> = []
    const service = createCarefulPassService({
      ...h.deps,
      sleep: async () => {
        reasons.push(service.status('m.md').waitingFor)
        h.state.power = reasons.length === 1 ? { onBattery: false, thermalPressure: 'serious' } : AC
      }
    })
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(reasons).toEqual(['battery-low', 'thermal'])
    expect(service.status('m.md').state).toBe('done')
  })

  it('does not run while the speech model is missing', async () => {
    const h = harness()
    let ready = false
    const service = createCarefulPassService({
      ...h.deps,
      modelReady: async () => ready,
      sleep: async () => {
        ready = true
      }
    })
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(h.state.decodes).toBeGreaterThan(0)
  })

  it('pauses when a live meeting starts mid-pass and starts over afterwards', async () => {
    const h = harness()
    let yields = 0
    const service = createCarefulPassService({
      ...h.deps,
      yieldToUi: async () => {
        yields += 1
        if (yields === 1) h.state.live = true
      },
      sleep: async () => {
        h.state.live = false
      }
    })
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(service.status('m.md').state).toBe('done')
    expect(h.written).toHaveLength(1) // partial windows are never merged
  })

  it('stops and writes nothing when the meeting is deleted mid-pass', async () => {
    const h = harness()
    const service = createCarefulPassService({
      ...h.deps,
      transcribe: async () => {
        service.cancel('m.md')
        return 'late'
      }
    })
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(h.written).toHaveLength(0)
    expect(service.status('m.md')).toEqual({ state: 'none' })
  })

  it('gives up after three failed attempts and still deletes the audio', async () => {
    const h = harness()
    const events: unknown[] = []
    const service = createCarefulPassService({
      ...h.deps,
      transcribe: async () => {
        throw new Error('decoder down')
      },
      onEvent: (e) => events.push(e)
    })
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(h.written).toHaveLength(0)
    expect(h.purged).toEqual(['pass-complete'])
    expect(events).toEqual([{ phase: 'gave-up' }])
    expect(service.status('m.md').state).toBe('none')
  })

  it('keeps cloud-final lines and the other channel untouched, and keeps a manual name', async () => {
    const lines: TranscriptLine[] = [
      {
        speaker: 'them',
        text: 'live one',
        t: START + 3_200,
        name: 'Ana',
        nameState: 'corrected-by-user',
        lang: 'English'
      },
      { speaker: 'them', text: 'provider text', t: START + 7_700, speech: { provider: 'x' } as never }
    ]
    const h = harness({}, lines)
    const service = createCarefulPassService(h.deps)
    await service.schedule(START, 'm.md')
    await service.idle()
    const out = h.written[0]
    const first = out.find((l) => l.t === START + 3_200)!
    expect(first).toMatchObject({ name: 'Ana', nameState: 'corrected-by-user', lang: 'English', speaker: 'them' })
    expect(first.text.startsWith('improved')).toBe(true)
    expect(out.find((l) => l.text === 'provider text')).toBeTruthy()
  })

  it('tells Review when the spool stopped early (storage limit)', async () => {
    const h = harness()
    h.deps.spool.finish = vi.fn(async () => ({ samples: { you: 12 * SR, them: 0 }, limited: true }))
    h.deps.spool.info = vi.fn(async () => ({ samples: { you: 12 * SR, them: 0 }, limited: true }))
    const service = createCarefulPassService(h.deps)
    await service.schedule(START, 'm.md')
    expect(service.status('m.md').limited).toBe(true)
    await service.idle()
    expect(service.status('m.md')).toMatchObject({ state: 'done', limited: true })
  })

  it('cancelAll stops every job and writes nothing (owner revoked)', async () => {
    const h = harness()
    const service = createCarefulPassService({
      ...h.deps,
      transcribe: async () => {
        service.cancelAll()
        return 'late'
      }
    })
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(h.written).toHaveLength(0)
    expect(service.status('m.md')).toEqual({ state: 'none' })
  })
  // SEC-03 item 2: consent revoked / setting switched off cancels the in-flight job.
  it('stops mid-pass, writes nothing and deletes the audio when the setting is switched off', async () => {
    const h = harness()
    h.deps.transcribe = async () => {
      h.state.decodes += 1
      if (h.state.decodes === 1) h.state.enabled = false
      return `improved ${h.state.decodes}`
    }
    const service = createCarefulPassService(h.deps)
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(h.written).toEqual([])
    expect(h.purged).toContain('setting-off')
    expect(h.state.decodes).toBeLessThan(6) // it did not decode every window of both channels
    expect(service.status('m.md').state).toBe('none')
  })

  it('does not merge decoded text into the meeting when the setting went off during the last window', async () => {
    const h = harness()
    h.deps.transcribe = async () => {
      h.state.decodes += 1
      if (h.state.decodes === 6) h.state.enabled = false // the very last window of the last channel
      return `improved ${h.state.decodes}`
    }
    const service = createCarefulPassService(h.deps)
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(h.written).toEqual([])
    expect(h.purged).toContain('setting-off')
    expect(service.status('m.md').state).toBe('none')
  })

  it('does not merge into the meeting when the setting goes off while the meeting file is being read', async () => {
    const h = harness()
    const read = h.deps.readMeeting
    h.deps.readMeeting = async (file) => {
      h.state.enabled = false // switched off during the (possibly slow) read, after the last revoke check
      return read(file)
    }
    const service = createCarefulPassService(h.deps)
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(h.written).toEqual([])
    expect(h.purged).toContain('setting-off')
    expect(service.status('m.md').state).toBe('none')
  })

  it('does not start a queued job once the setting is off, and deletes its audio', async () => {
    const h = harness()
    h.deps.spool.finish = vi.fn(async () => {
      h.state.enabled = false // switched off between Stop and the job's first turn
      return { samples: { you: 12 * SR, them: 12 * SR }, limited: false }
    })
    const service = createCarefulPassService(h.deps)
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(h.state.decodes).toBe(0)
    expect(h.written).toEqual([])
    expect(h.purged).toContain('setting-off')
  })
})
