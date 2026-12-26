import { join } from 'node:path'
import { app } from 'electron'
import { draftFilename } from '../../infra/storage/draft-transcript-write-state'
import { stamp } from './transcript-document-format'

/** Where a meeting waits when the meetings folder refused it (read-only, full, locked or gone). */
export const keptMeetingsDir = (): string => join(app.getPath('userData'), 'unsaved-meetings')

export const keptMeetingPath = (startedAt: number): string =>
  join(keptMeetingsDir(), draftFilename(startedAt, stamp(startedAt)))
