import type { AccountEntity, BrainIndex, PersonEntity } from '@shared/brain'
import type { QaBrainFixture } from '@shared/live-coach/qa'
import type { CalendarEventWithSensitivity } from '../../calendar'

/** What a seed writes through. Production passes the real brain store of the profile the app was launched with. */
export interface BrainSeedIo {
  writeAccount(slug: string, account: AccountEntity): Promise<void>
  writePerson(slug: string, person: PersonEntity): Promise<void>
  /** The saved meeting itself, so a confidential mark on it is what the brief's exclusion reads. */
  writeMeeting(file: string, markdown: string): Promise<void>
  readIndex(): Promise<BrainIndex>
  writeIndex(index: BrainIndex): Promise<void>
}

/** Seam: no calendar yet. */
export function acmeCalendar(_nowMs: number): CalendarEventWithSensitivity[] {
  return []
}

/** Seam: writes nothing yet. */
export async function seedBrainFixture(_fixture: QaBrainFixture, _io: BrainSeedIo): Promise<boolean> {
  return false
}
