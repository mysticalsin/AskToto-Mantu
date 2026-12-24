/** The second brain's side of a saved answer: who it was for, and whether its sources still hold. */
import type { Settings } from '@shared/ipc'
import { memoryServerClientEnabled } from '../memory-server/client'
import { meetingsCorpusStamp, readConfidentialMeetingsMemo } from './confidential-memo'
import {
  areBrainContextRecordsCurrent,
  areBrainContextSourcesCurrent,
  type BrainContextRecordFingerprint
} from './context'
import type { BrainContextOwner } from './context-envelope'
import { indexUnavailableAsync } from './store'

export function createAnswerProofs(settings: Settings, currentOwner: (s: Settings) => BrainContextOwner) {
  return {
    /** Asks the disk once: the revision in `stamp` is otherwise the one this device last saw. */
    look: async (): Promise<void> => void (await indexUnavailableAsync(settings)),
    stamp(): string | null {
      try {
        // Server memory changes where this device cannot see it, so nothing can be proved while it is on.
        if (memoryServerClientEnabled()) return null
        const owner = currentOwner(settings)
        return `${owner.profileKey}:${owner.brainRevision}`
      } catch {
        return null
      }
    },
    corpus: (): Promise<string> => meetingsCorpusStamp(settings),
    async stillTrue(meetings: {
      sources: { source: string; sourceRootId: string; sourceDigest: string }[]
      records: BrainContextRecordFingerprint[]
    }): Promise<boolean> {
      const confidential = await readConfidentialMeetingsMemo(settings)
      if (meetings.sources.some((ref) => confidential.has(ref.source))) return false
      return (
        (await areBrainContextRecordsCurrent(settings, meetings.records)) &&
        (await areBrainContextSourcesCurrent(settings, meetings.sources))
      )
    }
  }
}
