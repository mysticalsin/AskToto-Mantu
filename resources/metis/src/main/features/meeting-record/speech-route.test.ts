import { describe, expect, it } from 'vitest'
import { MeetingRecordSchema } from '@shared/meeting-record'
import { speechRouteAfterSwitch } from '@shared/speech-route'
import { createMeetingRecordService } from './index'
import type { RecordEditsDeps } from './record-edits-store'

const STARTED = 1_700_000_000_000

describe('speech route in the meeting record', () => {
  const store: RecordEditsDeps = {
    read: async () => null,
    decode: (bytes) => bytes.toString('utf8'),
    write: async () => undefined,
    remove: async () => undefined
  }
  const service = (speechRoute?: ReturnType<typeof speechRouteAfterSwitch>) =>
    createMeetingRecordService({
      readMeeting: async () => ({ ok: true, recap: '', lines: [], startedAt: STARTED, speechRoute }),
      folder: () => '/synthetic/meetings',
      encrypt: () => false,
      store,
      serialize: (_path, work) => work()
    })

  it('carries the route from the saved meeting into the record, and the record schema accepts it', async () => {
    const route = speechRouteAfterSwitch(60_000)
    const record = await service(route).get('a.md')
    expect(record.speechRoute).toEqual(route)
    expect(MeetingRecordSchema.safeParse(record).success).toBe(true)
  })

  it('omits the field for a meeting without one, which the schema also accepts', async () => {
    const record = await service().get('a.md')
    expect('speechRoute' in record).toBe(false)
    expect(MeetingRecordSchema.safeParse(record).success).toBe(true)
  })
})
