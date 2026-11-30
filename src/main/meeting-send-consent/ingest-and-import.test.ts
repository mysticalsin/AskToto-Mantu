import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  MeetingSendConsentReadSchema,
  MeetingSendConsentWriteSchema,
  aliasMeetingSend,
  armMeetingSend,
  declineArmedMeetingSends,
  flushConsentedImports,
  holdImportUntilAgree,
  meetingSendAgreed,
  meetingSendChoice,
  noteIngestWaiting,
  reloadMeetingSendConsentFromDisk,
  setMeetingSendChoice,
  setMeetingSendConsentPathForTests,
  takeConsentedIngestPaths
} from '../meeting-send-consent'

describe('meeting send ingest hold, import flush, and store parsing', () => {
  let file = ''

  afterEach(() => {
    setMeetingSendConsentPathForTests(null)
  })

  function fresh(): void {
    const dir = mkdtempSync(join(tmpdir(), 'metis-consent-'))
    file = join(dir, 'meeting-send-consent.json')
    setMeetingSendConsentPathForTests(file)
  }

  describe('brain ingest wait-until-Agree', () => {
    it('holds the path until Agree, then takeConsentedIngestPaths yields it once', async () => {
      fresh()
      noteIngestWaiting('m1', '/tmp/a.md')
      expect(takeConsentedIngestPaths()).toEqual([])
      await setMeetingSendChoice('m1', 'agree')
      expect(takeConsentedIngestPaths()).toEqual(['/tmp/a.md'])
      expect(takeConsentedIngestPaths()).toEqual([])
    })

    it('drops a waiting ingest on Decline so a later Agree cannot release it', async () => {
      fresh()
      noteIngestWaiting('m1', '/tmp/a.md')
      await setMeetingSendChoice('m1', 'decline')
      expect(takeConsentedIngestPaths()).toEqual([])
      await setMeetingSendChoice('m1', 'agree')
      expect(takeConsentedIngestPaths()).toEqual([])
    })

    it('does not queue a path when the meeting is already agreed or declined', async () => {
      fresh()
      await setMeetingSendChoice('agreed', 'agree')
      noteIngestWaiting('agreed', '/tmp/a.md')
      expect(takeConsentedIngestPaths()).toEqual([])

      await setMeetingSendChoice('declined', 'decline')
      noteIngestWaiting('declined', '/tmp/a.md')
      expect(takeConsentedIngestPaths()).toEqual([])
      await setMeetingSendChoice('declined', 'agree')
      expect(takeConsentedIngestPaths()).toEqual([])
    })

    it('releases a waiting path when Agree is recorded on the live id after aliasing', async () => {
      fresh()
      noteIngestWaiting('live-1', '/tmp/a.md')
      await aliasMeetingSend('live-1', '100-notes.md')
      expect(takeConsentedIngestPaths()).toEqual([])
      await setMeetingSendChoice('live-1', 'agree')
      expect(takeConsentedIngestPaths()).toEqual(['/tmp/a.md'])
      expect(takeConsentedIngestPaths()).toEqual([])
    })

    it('releases a waiting path when Agree is recorded on the saved filename after aliasing', async () => {
      fresh()
      noteIngestWaiting('live-1', '/tmp/a.md')
      await aliasMeetingSend('live-1', '100-notes.md')
      expect(takeConsentedIngestPaths()).toEqual([])
      await setMeetingSendChoice('100-notes.md', 'agree')
      expect(takeConsentedIngestPaths()).toEqual(['/tmp/a.md'])
    })

    it('dedups two aliased ids that wait on the same path', async () => {
      fresh()
      noteIngestWaiting('live-1', '/tmp/a.md')
      noteIngestWaiting('100-notes.md', '/tmp/a.md')
      await aliasMeetingSend('live-1', '100-notes.md')
      await setMeetingSendChoice('live-1', 'agree')
      expect(takeConsentedIngestPaths()).toEqual(['/tmp/a.md'])
    })
  })

  describe('import hold-until-Agree', () => {
    it('does not run the callback until Agree, then flushConsentedImports runs it once', async () => {
      fresh()
      let ran = 0
      holdImportUntilAgree('m1', async () => {
        ran += 1
      })
      expect(ran).toBe(0)
      await flushConsentedImports()
      expect(ran).toBe(0)
      await setMeetingSendChoice('m1', 'agree')
      expect(ran).toBe(0)
      await flushConsentedImports()
      expect(ran).toBe(1)
      await flushConsentedImports()
      expect(ran).toBe(1)
    })

    it('runs immediately when the meeting is already agreed, without a later flush', async () => {
      fresh()
      await setMeetingSendChoice('m1', 'agree')
      let ran = 0
      holdImportUntilAgree('m1', async () => {
        ran += 1
      })
      await Promise.resolve()
      expect(ran).toBe(1)
      await flushConsentedImports()
      expect(ran).toBe(1)
    })

    it('is a no-op when the meeting is already declined, including after a later flush', async () => {
      fresh()
      await setMeetingSendChoice('m1', 'decline')
      let ran = 0
      holdImportUntilAgree('m1', async () => {
        ran += 1
      })
      await flushConsentedImports()
      expect(ran).toBe(0)
      await setMeetingSendChoice('m1', 'agree')
      await flushConsentedImports()
      expect(ran).toBe(0)
    })

    it('drops a held import on Decline so a later Agree plus flush does not run it', async () => {
      fresh()
      let ran = 0
      holdImportUntilAgree('m1', async () => {
        ran += 1
      })
      await setMeetingSendChoice('m1', 'decline')
      await setMeetingSendChoice('m1', 'agree')
      await flushConsentedImports()
      expect(ran).toBe(0)
    })
  })

  describe('corrupt / invalid store', () => {
    it('reloads invalid JSON as empty grants without throwing', async () => {
      fresh()
      await setMeetingSendChoice('a', 'agree')
      expect(meetingSendAgreed('a')).toBe(true)
      writeFileSync(file, '{not-json')
      await expect(reloadMeetingSendConsentFromDisk()).resolves.toBeUndefined()
      expect(meetingSendAgreed('a')).toBe(false)
      expect(meetingSendChoice('a')).toBe(null)
    })

    it('keeps only agree/decline choices and non-empty alias strings', async () => {
      fresh()
      writeFileSync(
        file,
        JSON.stringify({
          choices: { a: 'agree', b: 'maybe', c: 1 },
          aliases: { x: '', y: 'z' }
        })
      )
      await reloadMeetingSendConsentFromDisk()
      expect(meetingSendChoice('a')).toBe('agree')
      expect(meetingSendChoice('b')).toBe(null)
      expect(meetingSendChoice('c')).toBe(null)
      await setMeetingSendChoice('z', 'decline')
      expect(meetingSendChoice('y')).toBe('decline')
      expect(meetingSendChoice('x')).toBe(null)
    })
  })

  describe('empty-id and arm no-ops', () => {
    it('does not grant when setMeetingSendChoice is called with an empty id', async () => {
      fresh()
      expect(await setMeetingSendChoice('', 'agree')).toEqual([])
      expect(meetingSendAgreed('')).toBe(false)
      expect(meetingSendChoice('')).toBe(null)
    })

    it('ignores aliasMeetingSend when from/to are empty or the same', async () => {
      fresh()
      await aliasMeetingSend('', 'target.md')
      await aliasMeetingSend('source.md', '')
      await aliasMeetingSend('same', 'same')
      await setMeetingSendChoice('target.md', 'agree')
      expect(meetingSendAgreed('source.md')).toBe(false)
      expect(meetingSendAgreed('same')).toBe(false)
      expect(meetingSendAgreed('target.md')).toBe(true)
    })

    it('ignores armMeetingSend after a choice exists so quit does not rewrite it', async () => {
      fresh()
      await setMeetingSendChoice('kept', 'agree')
      armMeetingSend('kept')
      armMeetingSend('other')
      expect(await declineArmedMeetingSends()).toEqual(['other'])
      expect(meetingSendChoice('kept')).toBe('agree')
      expect(meetingSendChoice('other')).toBe('decline')
    })
  })

  describe('Zod IPC schemas', () => {
    it('accepts a bounded read id and rejects extra keys, a missing id, and an overlong id', () => {
      expect(MeetingSendConsentReadSchema.safeParse({ id: 'ok' }).success).toBe(true)
      expect(MeetingSendConsentReadSchema.safeParse({ id: 'ok', extra: true }).success).toBe(false)
      expect(MeetingSendConsentReadSchema.safeParse({}).success).toBe(false)
      expect(MeetingSendConsentReadSchema.safeParse({ id: 'x'.repeat(301) }).success).toBe(false)
    })

    it('accepts agree or decline writes and rejects maybe, extra keys, and an empty id', () => {
      expect(MeetingSendConsentWriteSchema.safeParse({ id: 'ok', choice: 'agree' }).success).toBe(true)
      expect(MeetingSendConsentWriteSchema.safeParse({ id: 'ok', choice: 'decline' }).success).toBe(true)
      expect(MeetingSendConsentWriteSchema.safeParse({ id: 'ok', choice: 'maybe' }).success).toBe(false)
      expect(MeetingSendConsentWriteSchema.safeParse({ id: 'ok', choice: 'agree', extra: 1 }).success).toBe(false)
      expect(MeetingSendConsentWriteSchema.safeParse({ id: '', choice: 'agree' }).success).toBe(false)
    })
  })
})
