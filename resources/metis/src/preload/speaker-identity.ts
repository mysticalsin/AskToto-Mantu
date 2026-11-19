import type { IpcRenderer } from 'electron'
import {
  SPEAKER_IDENTITY_IPC,
  type SpeakerDeleteResult,
  type SpeakerProfilesResult,
  type SpeakerRenameRequest,
  type SpeakerRenameResult,
  type SpeakerScope,
  type SpeakerSuggestions
} from '../shared/speaker-identity-ipc'

/** Speaker identity bridge: rename a speaker, invite suggestions, and the saved voices list. */
export function createSpeakerIdentityPreloadApi(ipc: Pick<IpcRenderer, 'invoke'>): {
  renameSpeaker(request: SpeakerRenameRequest): Promise<SpeakerRenameResult>
  getSpeakerSuggestions(scope: SpeakerScope): Promise<SpeakerSuggestions>
  getSpeakerProfiles(): Promise<SpeakerProfilesResult>
  deleteSpeakerProfile(name: string): Promise<SpeakerDeleteResult>
  forgetAllSpeakerProfiles(): Promise<SpeakerDeleteResult>
} {
  return {
    renameSpeaker: (request) => ipc.invoke(SPEAKER_IDENTITY_IPC.rename, request),
    getSpeakerSuggestions: (scope) => ipc.invoke(SPEAKER_IDENTITY_IPC.suggestions, { scope }),
    getSpeakerProfiles: () => ipc.invoke(SPEAKER_IDENTITY_IPC.profiles),
    deleteSpeakerProfile: (name) => ipc.invoke(SPEAKER_IDENTITY_IPC.deleteProfile, { name }),
    forgetAllSpeakerProfiles: () => ipc.invoke(SPEAKER_IDENTITY_IPC.forgetAll)
  }
}
