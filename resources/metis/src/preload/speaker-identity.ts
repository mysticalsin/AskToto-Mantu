import type { IpcRenderer } from 'electron'
import type {
  SpeakerDeleteResult,
  SpeakerProfilesResult,
  SpeakerRenameRequest,
  SpeakerRenameResult,
  SpeakerScope,
  SpeakerSuggestions
} from '../shared/speaker-identity-ipc'

/** Speaker identity bridge: rename a speaker, invite suggestions, and the saved voices list. */
export function createSpeakerIdentityPreloadApi(_ipc: Pick<IpcRenderer, 'invoke'>): {
  renameSpeaker(request: SpeakerRenameRequest): Promise<SpeakerRenameResult>
  getSpeakerSuggestions(scope: SpeakerScope): Promise<SpeakerSuggestions>
  getSpeakerProfiles(): Promise<SpeakerProfilesResult>
  deleteSpeakerProfile(name: string): Promise<SpeakerDeleteResult>
  forgetAllSpeakerProfiles(): Promise<SpeakerDeleteResult>
} {
  // Seam: nothing is sent to main yet.
  return {
    renameSpeaker: async () => ({ ok: false, reason: 'unavailable' }),
    getSpeakerSuggestions: async () => ({ source: 'none', names: [] }),
    getSpeakerProfiles: async () => ({ ok: false, reason: 'unavailable' }),
    deleteSpeakerProfile: async () => ({ ok: false, reason: 'unavailable' }),
    forgetAllSpeakerProfiles: async () => ({ ok: false, reason: 'unavailable' })
  }
}
