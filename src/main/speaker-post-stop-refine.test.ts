import { describe, expect, it, vi } from 'vitest'
import { refineLiveSavedSpeakersWithPyAnnote, type SpeakerPostStopDeps } from './speaker-post-stop-refine'

describe('refineLiveSavedSpeakersWithPyAnnote', () => {
  it('keeps one name for one person when the diarizer splits their voice in two', async () => {
    const t0 = 1_700_000_000_000
    const them = (name: string, at: number) => ({ speaker: 'them' as const, name, text: 'a line', t: at })
    let saved: { name?: string }[] = []
    const deps = {
      speakerIdProcessingEnabled: () => true,
      getSettings: () => ({}),
      safeMeetingBasename: (file: string) => file,
      getSpeakerId: () => ({
        diarizeAudio: async () => ({
          speakerCount: 2,
          segments: [
            { startSec: 0, endSec: 6, speaker: 'Speaker 1', overlap: false },
            { startSec: 6.25, endSec: 12.25, speaker: 'Speaker 2', overlap: false }
          ]
        })
      }),
      recallRead: async () => ({
        ok: true,
        lines: [them('Ada Quill', t0 + 6000), them('Ada Quill', t0 + 60_000), them('Speaker 7', t0 + 61_000)]
      }),
      getActiveMeetingContext: () => ({}),
      requireAuth: () => false,
      authStatus: () => ({}),
      updateMeetingTranscript: async (_s: unknown, _f: string, lines: { name?: string }[]) => {
        saved = lines
        return { ok: true }
      },
      auditLog: vi.fn(),
      enqueueIngest: async () => undefined,
      resolveMeetingsFolder: () => '/meetings',
      releaseSpeakerEmbedding: async () => undefined
    } as unknown as SpeakerPostStopDeps
    const chunk = (startSec: number, capturedAtMs: number) => ({
      startSec,
      endSec: startSec + 6,
      capturedAtMs,
      durationMs: 6000
    })
    await refineLiveSavedSpeakersWithPyAnnote(deps, 'meeting.md', {
      pcm: new Float32Array(16),
      timeline: [chunk(0, t0 + 6000), chunk(6.25, t0 + 60_000)]
    })
    expect(saved.map((l) => l.name)).toEqual(['Ada Quill', 'Ada Quill', 'Ada Quill'])
  })

  it('never spreads the name of the person using the app to the other side of the call', async () => {
    const t0 = 1_700_000_000_000
    let saved: { name?: string }[] = []
    const deps = {
      speakerIdProcessingEnabled: () => true,
      getSettings: () => ({}),
      safeMeetingBasename: (file: string) => file,
      getSpeakerId: () => ({
        diarizeAudio: async () => ({
          speakerCount: 1,
          segments: [{ startSec: 0, endSec: 12.25, speaker: 'Speaker 1', overlap: false }]
        })
      }),
      recallRead: async () => ({
        ok: true,
        lines: [
          { speaker: 'them', name: 'Robin Vale', text: 'a line', t: t0 + 6000 },
          { speaker: 'them', name: 'Speaker 1', text: 'a line', t: t0 + 60_000 }
        ]
      }),
      getActiveMeetingContext: () => ({ operatorName: 'Robin Vale' }),
      requireAuth: () => false,
      authStatus: () => ({}),
      updateMeetingTranscript: async (_s: unknown, _f: string, lines: { name?: string }[]) => {
        saved = lines
        return { ok: true }
      },
      auditLog: vi.fn(),
      enqueueIngest: async () => undefined,
      resolveMeetingsFolder: () => '/meetings',
      releaseSpeakerEmbedding: async () => undefined
    } as unknown as SpeakerPostStopDeps
    await refineLiveSavedSpeakersWithPyAnnote(deps, 'meeting.md', {
      pcm: new Float32Array(16),
      timeline: [
        { startSec: 0, endSec: 6, capturedAtMs: t0 + 6000, durationMs: 6000 },
        { startSec: 6.25, endSec: 12.25, capturedAtMs: t0 + 60_000, durationMs: 6000 }
      ]
    })
    expect(saved.map((l) => l.name ?? '').filter((name) => name === 'Robin Vale').length).toBeLessThanOrEqual(1)
  })
})
