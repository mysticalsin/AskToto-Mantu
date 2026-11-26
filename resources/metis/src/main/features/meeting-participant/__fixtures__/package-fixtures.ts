/** Test-only: a synthetic notes package, valid under the shared contract. */
import type { MeetingPackage } from '@shared/meeting-participant/package'

export const PKG_KEY = `m1:${'A'.repeat(43)}`
export const PKG_ID_1 = 'a'.repeat(32)
export const PKG_ID_2 = 'b'.repeat(32)

export function samplePackage(over: Partial<MeetingPackage> = {}): MeetingPackage {
  return {
    v: 1,
    packageId: PKG_ID_1,
    meetingKey: PKG_KEY,
    title: 'Launch sync',
    endedAt: 1_800_003_600_000,
    recipientName: 'Ada Example',
    markdown:
      '# Launch sync\n\n## Your action items\n\n- Send the launch checklist\n\n## Overview\n\nThe team agreed the date.\n\n## Transcript\n\n[00:01] Ada Example: Ship on Tuesday.\n',
    notes: {
      overview: 'The team agreed the date.',
      keyPoints: [{ topic: 'Date', speaker: 'Ada Example', text: 'Ship on Tuesday.' }],
      actionItems: [{ text: 'Send the launch checklist', owner: 'Ada Example' }]
    },
    yourActionItems: [{ text: 'Send the launch checklist' }],
    ...over
  }
}
