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

/** One channel, three voiced windows. The other channel is empty so a single failure is one of three. */
function themOnly(h: Harness): void {
  h.deps.spool.read = vi.fn(async function* (_startedAt: number, channel: 'you' | 'them') {
    if (channel === 'you') return
    yield { startMs: START, pcm: bursts() }
  })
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

  it('keeps the spool after one failing window of three and reports that failure', async () => {
    const h = harness()
    themOnly(h)
    const events: Array<{ phase: string; failedWindows?: number; windows?: number }> = []
    const afterFirst: Array<{
      purged: string[]
      state?: string
      event?: { phase: string; failedWindows?: number; windows?: number }
    }> = []
    const service = createCarefulPassService({
      ...h.deps,
      transcribe: async () => {
        h.state.decodes += 1
        if (h.state.decodes === 2) throw new Error('decode failed')
        return `improved ${h.state.decodes}`
      },
      onEvent: (event) => events.push(event),
      sleep: async () => {
        if (afterFirst.length === 0) {
          afterFirst.push({ purged: [...h.purged], state: service.status('m.md').state, event: events[0] })
        }
        service.cancel('m.md')
      }
    })
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(afterFirst).toHaveLength(1)
    const first = afterFirst[0]
    if (!first) throw new Error('first pass did not record')
    expect(first.purged).toEqual([])
    expect(first.state).toBe('waiting')
    expect(first.event).toMatchObject({ phase: 'completed', failedWindows: 1, windows: 2 })
    expect(h.written).toHaveLength(1)
    expect(h.purged).toEqual([])
    expect(service.status('m.md')).toEqual({ state: 'none' })
    expect(JSON.stringify(events)).not.toContain('improved')
  })

  it('purges the spool once a retry decodes every window', async () => {
    const h = harness()
    themOnly(h)
    const events: Array<{ phase: string; failedWindows?: number }> = []
    const service = createCarefulPassService({
      ...h.deps,
      transcribe: async () => {
        h.state.decodes += 1
        if (h.state.decodes === 2) throw new Error('decode failed')
        return `improved ${h.state.decodes}`
      },
      onEvent: (event) => events.push(event)
    })
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(events.map((event) => event.failedWindows)).toEqual([1, 0])
    expect(events.every((event) => event.phase === 'completed')).toBe(true)
    expect(h.purged).toEqual(['pass-complete'])
    expect(h.written).toHaveLength(2)
    expect(h.deps.spool.read).toHaveBeenCalledTimes(4)
    expect(service.status('m.md')).toMatchObject({ state: 'done', percent: 100, revision: 1 })
  })

  it('purges a persistent partial failure only after the maximum attempts', async () => {
    const h = harness()
    themOnly(h)
    const events: Array<{ phase: string; failedWindows?: number }> = []
    const purgedBeforeRetry: number[] = []
    const service = createCarefulPassService({
      ...h.deps,
      transcribe: async () => {
        h.state.decodes += 1
        if (h.state.decodes % 3 === 2) throw new Error('decode failed')
        return `improved ${h.state.decodes}`
      },
      onEvent: (event) => events.push(event),
      sleep: async () => {
        purgedBeforeRetry.push(h.purged.length)
      }
    })
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(purgedBeforeRetry).toEqual([0, 0])
    expect(h.purged).toEqual(['pass-complete'])
    expect(h.written).toHaveLength(3)
    expect(events.filter((event) => event.phase === 'completed')).toHaveLength(3)
    expect(events.every((event) => event.phase !== 'completed' || event.failedWindows === 1)).toBe(true)
    expect(events.at(-1)).toEqual({ phase: 'gave-up', failedWindows: 1 })
    expect(service.status('m.md').state).toBe('none')
    expect(JSON.stringify(events)).not.toContain('improved')
  })

  it('reports zero failed windows and purges when every window decodes', async () => {
    const h = harness()
    const events: Array<{ phase: string; failedWindows?: number; windows?: number }> = []
    const service = createCarefulPassService({
      ...h.deps,
      onEvent: (event) => events.push(event)
    })
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ phase: 'completed', failedWindows: 0, windows: 6 })
    expect(h.purged).toEqual(['pass-complete'])
    expect(service.status('m.md')).toMatchObject({ state: 'done', revision: 1 })
  })

  it('keeps the spool when one channel fails and the other decodes', async () => {
    const h = harness()
    const events: Array<{ phase: string; failedWindows?: number; windows?: number }> = []
    let afterFirst: { purged: string[]; failed?: number } | null = null
    const service = createCarefulPassService({
      ...h.deps,
      transcribe: async () => {
        h.state.decodes += 1
        if (h.state.decodes <= 3) throw new Error('decode failed')
        return `improved ${h.state.decodes}`
      },
      onEvent: (event) => events.push(event),
      sleep: async () => {
        if (!afterFirst) afterFirst = { purged: [...h.purged], failed: events[0]?.failedWindows }
        service.cancel('m.md')
      }
    })
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(afterFirst).toEqual({ purged: [], failed: 3 })
    expect(events[0]).toMatchObject({ phase: 'completed', windows: 3, failedWindows: 3 })
    expect(h.written).toHaveLength(1)
    expect(h.purged).toEqual([])
    expect(JSON.stringify(events)).not.toContain('improved')
  })

  it('deletes the audio for consent when the setting turns off while a partial pass waits to retry', async () => {
    const h = harness()
    themOnly(h)
    const events: Array<{ phase: string; failedWindows?: number }> = []
    const service = createCarefulPassService({
      ...h.deps,
      transcribe: async () => {
        h.state.decodes += 1
        if (h.state.decodes === 2) throw new Error('decode failed')
        return `improved ${h.state.decodes}`
      },
      onEvent: (event) => events.push(event),
      sleep: async () => {
        h.state.enabled = false
      }
    })
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(h.written).toHaveLength(1)
    expect(h.purged).toEqual(['setting-off'])
    expect(events).toEqual([expect.objectContaining({ phase: 'completed', failedWindows: 1 })])
    expect(service.status('m.md')).toEqual({ state: 'none' })
    expect(JSON.stringify(events)).not.toContain('improved')
  })

  it('keeps an edit that reached the meeting while the merge was running', async () => {
    const h = harness()
    let reads = 0
    let current: TranscriptLine[] = [{ speaker: 'them', text: 'live one', t: START + 3_200 }]
    h.deps.readMeeting = async () => {
      const lines = current.map((line) => ({ ...line }))
      if (++reads === 1) current = current.map((line) => ({ ...line, name: 'Ada Quill' }))
      return { ok: true, lines }
    }
    const service = createCarefulPassService(h.deps)
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(h.written.at(-1)?.find((line) => line.speaker === 'them')?.name).toBe('Ada Quill')
  })

  it('merges a retry onto the lines the partial pass already wrote', async () => {
    const h = harness()
    themOnly(h)
    let current: TranscriptLine[] = [
      { speaker: 'them', text: 'live one', t: START + 3_200 },
      { speaker: 'you', text: 'live mine', t: START + 3_200 },
      { speaker: 'them', text: 'live two', t: START + 7_700 }
    ]
    h.deps.readMeeting = async () => ({ ok: true, lines: current.map((line) => ({ ...line })) })
    h.deps.writeLines = async (_file, next) => {
      current = next.map((line) => ({ ...line }))
      h.written.push(next)
      return true
    }
    const service = createCarefulPassService({
      ...h.deps,
      transcribe: async () => {
        h.state.decodes += 1
        if (h.state.decodes === 2) throw new Error('decode failed')
        return `improved ${h.state.decodes}`
      }
    })
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(h.written).toHaveLength(2)
    const them = h.written[1].filter((line) => line.speaker === 'them').map((line) => line.text)
    expect(new Set(them).size).toBe(them.length)
    expect(them.filter((text) => text.startsWith('improved')).length).toBe(3)
    expect(h.written[1].some((line) => line.speaker === 'you' && line.text === 'live mine')).toBe(true)
    expect(h.purged).toEqual(['pass-complete'])
  })

  it('purges when the last allowed attempt decodes every window', async () => {
    const h = harness()
    themOnly(h)
    const events: Array<{ phase: string; failedWindows?: number }> = []
    const service = createCarefulPassService({
      ...h.deps,
      transcribe: async () => {
        h.state.decodes += 1
        if (h.state.decodes === 2 || h.state.decodes === 5) throw new Error('decode failed')
        return `improved ${h.state.decodes}`
      },
      onEvent: (event) => events.push(event)
    })
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(events.map((event) => event.failedWindows)).toEqual([1, 1, 0])
    expect(events.every((event) => event.phase === 'completed')).toBe(true)
    expect(h.purged).toEqual(['pass-complete'])
    expect(h.written).toHaveLength(3)
    expect(service.status('m.md')).toMatchObject({ state: 'done', percent: 100, revision: 1 })
    expect(JSON.stringify(events)).not.toContain('improved')
  })

  it('counts failed windows on every slab and retries that audio', async () => {
    const h = harness()
    h.deps.spool.read = vi.fn(async function* (_startedAt: number, channel: 'you' | 'them') {
      if (channel === 'you') return
      yield { startMs: START, pcm: bursts() }
      yield { startMs: START + 20_000, pcm: bursts() }
    })
    const events: Array<{ phase: string; failedWindows?: number; windows?: number }> = []
    const service = createCarefulPassService({
      ...h.deps,
      transcribe: async () => {
        h.state.decodes += 1
        if (h.state.decodes === 2 || h.state.decodes === 4) throw new Error('decode failed')
        return `improved ${h.state.decodes}`
      },
      onEvent: (event) => events.push(event)
    })
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(events.map((event) => event.phase)).toEqual(['completed', 'completed'])
    expect(events.map((event) => event.failedWindows)).toEqual([2, 0])
    expect(events.map((event) => event.windows)).toEqual([4, 6])
    expect(h.purged).toEqual(['pass-complete'])
    expect(h.deps.spool.read).toHaveBeenCalledTimes(4)
    expect(JSON.stringify(events)).not.toContain('improved')
  })

  it('stops without a pass purge when the spool disappears during a partial retry', async () => {
    const h = harness()
    themOnly(h)
    const events: Array<{ phase: string; failedWindows?: number }> = []
    const service = createCarefulPassService({
      ...h.deps,
      transcribe: async () => {
        h.state.decodes += 1
        if (h.state.decodes === 2) throw new Error('decode failed')
        return `improved ${h.state.decodes}`
      },
      onEvent: (event) => events.push(event),
      sleep: async () => {
        h.deps.spool.info = vi.fn(async () => null)
      }
    })
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(events).toEqual([expect.objectContaining({ phase: 'completed', failedWindows: 1, windows: 2 })])
    expect(h.purged).toEqual([])
    expect(h.written).toHaveLength(1)
    expect(service.status('m.md')).toEqual({ state: 'none' })
    expect(JSON.stringify(events)).not.toContain('improved')
  })

  it('keeps the live line for a window that fails again on the next partial pass', async () => {
    const h = harness()
    themOnly(h)
    let current: TranscriptLine[] = [
      { speaker: 'them', text: 'live one', t: START + 3_200 },
      { speaker: 'you', text: 'live mine', t: START + 3_200 },
      { speaker: 'them', text: 'live two', t: START + 7_700 }
    ]
    h.deps.readMeeting = async () => ({ ok: true, lines: current.map((line) => ({ ...line })) })
    h.deps.writeLines = async (_file, next) => {
      current = next.map((line) => ({ ...line }))
      h.written.push(next)
      return true
    }
    const service = createCarefulPassService({
      ...h.deps,
      transcribe: async () => {
        h.state.decodes += 1
        if (h.state.decodes === 2 || h.state.decodes === 5) throw new Error('decode failed')
        return `improved ${h.state.decodes}`
      },
      sleep: async () => {
        if (h.written.length === 2) service.cancel('m.md')
      }
    })
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(h.written).toHaveLength(2)
    const second = h.written[1]
    expect(second.some((line) => line.text === 'live two' && line.speaker === 'them')).toBe(true)
    expect(second.some((line) => line.speaker === 'you' && line.text === 'live mine')).toBe(true)
    expect(second.filter((line) => line.text === 'live two')).toHaveLength(1)
    expect(h.purged).toEqual([])
    expect(service.status('m.md')).toEqual({ state: 'none' })
  })

  it('reports zero failed windows and purges when the spool has no speech', async () => {
    const h = harness()
    h.deps.spool.read = vi.fn(async function* () {
      /* no slabs */
    })
    const events: Array<{ phase: string; failedWindows?: number; windows?: number }> = []
    const service = createCarefulPassService({
      ...h.deps,
      onEvent: (event) => events.push(event)
    })
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(h.state.decodes).toBe(0)
    expect(events).toEqual([{ phase: 'completed', windows: 0, replaced: 0, inserted: 0, failedWindows: 0 }])
    expect(h.written).toEqual([])
    expect(h.purged).toEqual(['pass-complete'])
    expect(service.status('m.md')).toMatchObject({ state: 'done', revision: 1 })
  })

  it('a revoked job still stops as gone and does not finish the pass', async () => {
    const h = harness()
    const events: Array<{ phase: string }> = []
    let sleeps = 0
    h.deps.spool.read = vi.fn(async function* () {
      h.state.enabled = false
      throw new Error('spool unreadable')
    })
    const service = createCarefulPassService({
      ...h.deps,
      onEvent: (event) => events.push(event),
      sleep: async () => {
        sleeps += 1
      }
    })
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(h.written).toEqual([])
    expect(h.purged).toEqual(['setting-off'])
    expect(events).toEqual([])
    expect(sleeps).toBeLessThanOrEqual(1)
    expect(service.status('m.md')).toEqual({ state: 'none' })
  })

  it('keeps the audio when the meeting write keeps failing', async () => {
    const h = harness()
    const events: Array<{ phase: string }> = []
    let writes = 0
    h.deps.writeLines = async () => {
      writes += 1
      return false
    }
    const service = createCarefulPassService({ ...h.deps, onEvent: (event) => events.push(event) })
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(writes).toBe(3)
    expect(h.purged).toEqual([])
    expect(events).toEqual([{ phase: 'gave-up' }])
    expect(JSON.stringify(events).includes('improved')).toBe(false)
    expect(service.status('m.md').state).toBe('none')
  })

  it('keeps the audio when the meeting cannot be read', async () => {
    const h = harness()
    let reads = 0
    h.deps.readMeeting = async () => {
      reads += 1
      return { ok: false }
    }
    const service = createCarefulPassService(h.deps)
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(reads).toBe(3)
    expect(h.written).toHaveLength(0)
    expect(h.purged).toEqual([])
  })

  it('keeps the audio when the meeting read throws', async () => {
    const h = harness()
    let reads = 0
    h.deps.readMeeting = async () => {
      reads += 1
      throw new Error('disk')
    }
    const service = createCarefulPassService(h.deps)
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(reads).toBe(3)
    expect(h.written).toHaveLength(0)
    expect(h.purged).toEqual([])
  })

  it('passes the saved meeting language into every redecode window', async () => {
    const seen: Array<string | null | undefined> = []
    const h = harness()
    h.deps.meetingLanguage = async () => 'French'
    h.deps.transcribe = async (_samples, language) => {
      seen.push(language)
      h.state.decodes += 1
      return `improved ${h.state.decodes}`
    }
    const service = createCarefulPassService(h.deps)
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every((language) => language === 'French')).toBe(true)
  })

  it('keeps the audio when the meeting write throws', async () => {
    const h = harness()
    h.deps.writeLines = async () => {
      throw new Error('disk')
    }
    const service = createCarefulPassService(h.deps)
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(h.purged).toEqual([])
    expect(h.written).toHaveLength(0)
  })

  it('releases the recognizer after a careful pass completes when no live meeting is active', async () => {
    const h = harness()
    const releaseRecognizer = vi.fn(async () => undefined)
    const service = createCarefulPassService({
      ...h.deps,
      releaseRecognizer
    } as Parameters<typeof createCarefulPassService>[0])
    await service.schedule(START, 'm.md')
    await service.idle()
    expect(service.status('m.md').state).toBe('done')
    expect(releaseRecognizer).toHaveBeenCalledTimes(1)
  })
})
