// Crash recovery resumes audio before the launch sweep deletes it (0f379f9568).
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import fc from 'fast-check'
import { afterEach, describe, expect, it } from 'vitest'
import type { CarefulPassService } from './careful-pass-service'
import {
  isMeetingBasename,
  resumeCrashedMeetingAudio,
  type MeetingAudioLaunchDeps
} from './meeting-audio-launch'
import { removeMeetingAudioOnQuit } from './meeting-audio-quit'
import type { AbandonedMeetingAudio, MeetingAudioSpool } from './meeting-audio-spool'

const SEED = 20261129
const dirs: string[] = []
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true })
})

interface Item {
  startedAt: number
  file?: string
  retarget: boolean
  retargetOk: boolean
}

const itemArb: fc.Arbitrary<Item> = fc.record({
  startedAt: fc.integer({ min: 1_700_000_000_000, max: 1_800_000_000_000 }),
  file: fc.option(fc.constant('synthetic.md'), { nil: undefined }),
  retarget: fc.boolean(),
  retargetOk: fc.boolean()
})

function abandoned(item: Item): AbandonedMeetingAudio {
  return {
    startedAt: item.startedAt,
    state: item.file ? 'ready' : 'recording',
    ...(item.file ? { file: item.file } : {}),
    ...(item.retarget ? { retarget: true } : {})
  }
}

describe('crashed meeting audio is resumed before it is swept (0f379f9568)', () => {
  it('schedules a saved file, journals only an unsaved recording, then sweeps', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(itemArb, { minLength: 0, maxLength: 5, selector: (item) => item.startedAt }),
        async (items) => {
          const log: string[] = []
          const byStart = new Map(items.map((item) => [item.startedAt, item]))
          const spool = {
            abandoned: async () => items.map(abandoned),
            retarget: async (startedAt: number) => byStart.get(startedAt)?.retargetOk === true,
            sweep: async (options?: { previousProcess?: boolean }) => {
              log.push(options?.previousProcess === true ? 'sweep:previous' : 'sweep:other')
            }
          }
          const service = {
            schedule: async (startedAt: number, file: string) => {
              log.push(`schedule:${startedAt}:${file}`)
            },
            recoverUnsaved: async (startedAt: number) => {
              log.push(`recover:${startedAt}`)
            },
            idle: async () => {
              log.push('idle')
            }
          }
          await resumeCrashedMeetingAudio({
            spool: spool as unknown as MeetingAudioSpool,
            service: service as unknown as CarefulPassService,
            files: async () => ['synthetic.md'],
            saveRecording: async () => true
          } as MeetingAudioLaunchDeps)
          expect(log.at(-1)).toBe('sweep:previous')
          expect(log.filter((line) => line.startsWith('sweep'))).toEqual(['sweep:previous'])
          const sweepAt = log.indexOf('sweep:previous')
          for (const item of items) {
            const scheduled = `schedule:${item.startedAt}:synthetic.md`
            const recovered = `recover:${item.startedAt}`
            if (item.file) {
              expect(log).not.toContain(recovered)
              if (item.retarget && !item.retargetOk) expect(log).not.toContain(scheduled)
              else {
                expect(log).toContain(scheduled)
                expect(log.indexOf(scheduled)).toBeLessThan(sweepAt)
              }
            } else if (item.retarget) {
              expect(log).not.toContain(scheduled)
              expect(log).not.toContain(recovered)
            } else {
              expect(log).toContain(recovered)
              expect(log.indexOf(recovered)).toBeLessThan(sweepAt)
            }
          }
        }
      ),
      { seed: SEED, numRuns: 40 }
    )
  })

  it('still sweeps when a resume throws', async () => {
    let swept = false
    await resumeCrashedMeetingAudio({
      spool: {
        abandoned: async () => [{ startedAt: 1_700_000_000_000, state: 'ready', file: 'synthetic.md' }],
        sweep: async () => {
          swept = true
        }
      } as unknown as MeetingAudioSpool,
      service: {
        schedule: async () => {
          throw new Error('synthetic')
        },
        idle: async () => undefined
      } as unknown as CarefulPassService,
      files: async () => ['synthetic.md']
    })
    expect(swept).toBe(true)
  })

  it('a meeting basename is one .md segment, and quit deletes only the spool folder', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 300 }), (name) => {
        const accept =
          name.length > 0 &&
          name.length <= 240 &&
          name === basename(name) &&
          name.endsWith('.md') &&
          !name.includes('\0')
        expect(isMeetingBasename(name)).toBe(accept)
      }),
      { seed: SEED, numRuns: 200 }
    )
    expect(isMeetingBasename('../synthetic.md')).toBe(false)
    expect(isMeetingBasename('synthetic/note.md')).toBe(false)
    expect(isMeetingBasename('note.txt')).toBe(false)
    fc.assert(
      fc.property(fc.stringOf(fc.constantFrom(...'abc'), { minLength: 1, maxLength: 8 }), (sibling) => {
        const base = mkdtempSync(join(tmpdir(), 'synthetic-quit-'))
        dirs.push(base)
        mkdirSync(join(base, 'meeting-audio'))
        mkdirSync(join(base, sibling))
        writeFileSync(join(base, 'meeting-audio', 'chunk'), 'synthetic')
        writeFileSync(join(base, sibling, 'keep'), 'synthetic')
        removeMeetingAudioOnQuit(base)
        expect(() => removeMeetingAudioOnQuit(base)).not.toThrow()
        expect(existsSync(join(base, 'meeting-audio'))).toBe(false)
        expect(existsSync(join(base, sibling, 'keep'))).toBe(true)
      }),
      { seed: SEED, numRuns: 20 }
    )
  })
})
