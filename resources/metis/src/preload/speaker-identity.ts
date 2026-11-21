import type { IpcRenderer } from 'electron'
import {
  SPEAKER_IDENTITY_IPC,
  type SpeakerDeleteResult,
  type SpeakerNotMeRequest,
  type SpeakerOwnerResult,
  type SpeakerProfilesResult,
  type SpeakerRenameRequest,
  type SpeakerRenameResult,
  type SpeakerScope,
  type SpeakerSuggestions,
  type SpeakerThisIsMeRequest
} from '../shared/speaker-identity-ipc'

/** Speaker identity bridge: rename a speaker, mark who is the owner, invite suggestions, and the saved voices list. */
export function createSpeakerIdentityPreloadApi(ipc: Pick<IpcRenderer, 'invoke'>): {
  renameSpeaker(request: SpeakerRenameRequest): Promise<SpeakerRenameResult>
  speakerThisIsMe(request: SpeakerThisIsMeRequest): Promise<SpeakerOwnerResult>
  speakerNotMe(request: SpeakerNotMeRequest): Promise<SpeakerOwnerResult>
  getSpeakerSuggestions(scope: SpeakerScope): Promise<SpeakerSuggestions>
  getSpeakerProfiles(): Promise<SpeakerProfilesResult>
  deleteSpeakerProfile(name: string): Promise<SpeakerDeleteResult>
  forgetAllSpeakerProfiles(): Promise<SpeakerDeleteResult>
} {
  return {
    renameSpeaker: (request) => ipc.invoke(SPEAKER_IDENTITY_IPC.rename, request),
    speakerThisIsMe: (request) => ipc.invoke(SPEAKER_IDENTITY_IPC.thisIsMe, request),
    speakerNotMe: (request) => ipc.invoke(SPEAKER_IDENTITY_IPC.notMe, request),
    getSpeakerSuggestions: (scope) => ipc.invoke(SPEAKER_IDENTITY_IPC.suggestions, { scope }),
    getSpeakerProfiles: () => ipc.invoke(SPEAKER_IDENTITY_IPC.profiles),
    deleteSpeakerProfile: (name) => ipc.invoke(SPEAKER_IDENTITY_IPC.deleteProfile, { name }),
    forgetAllSpeakerProfiles: () => ipc.invoke(SPEAKER_IDENTITY_IPC.forgetAll)
  }
}
