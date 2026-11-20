import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import {
  SPEAKER_IDENTITY_IPC,
  SpeakerDeleteProfileRequestSchema,
  SpeakerRenameRequestSchema,
  SpeakerNotMeRequestSchema,
  SpeakerSuggestionsRequestSchema,
  SpeakerThisIsMeRequestSchema,
  type SpeakerDeleteResult,
  type SpeakerOwnerResult,
  type SpeakerProfilesResult,
  type SpeakerRenameResult,
  type SpeakerSuggestions
} from '@shared/speaker-identity-ipc'
import type { SpeakerIdentityService } from '../features/speaker-identity/service'

export interface SpeakerIdentityIpcDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  /** The overlay's main-window top-frame gate (throws for any other sender). */
  assertMainWindow(event: IpcMainInvokeEvent): void
  requireAuth(): boolean
  service: SpeakerIdentityService
}

const UNAVAILABLE = { ok: false, reason: 'unavailable' } as const
const INVALID = { ok: false, reason: 'invalid' } as const
const NO_SUGGESTIONS: SpeakerSuggestions = { source: 'none', names: [] }

/**
 * Rename, This is me, Not me, suggestions and the saved voices list. Every channel is sender-validated before anything else. Rename and
 * suggestions answer a signed-out window with nothing; listing and deleting saved voices is local only and works
 * signed out. Payloads are strict; refusals say why in one word and never echo the payload.
 */
export function registerSpeakerIdentityIpc(deps: SpeakerIdentityIpcDeps): void {
  const { ipcMain, service } = deps
  ipcMain.handle(SPEAKER_IDENTITY_IPC.rename, async (event, raw: unknown): Promise<SpeakerRenameResult> => {
    deps.assertMainWindow(event)
    if (!deps.requireAuth()) return UNAVAILABLE
    const parsed = SpeakerRenameRequestSchema.safeParse(raw)
    return parsed.success ? service.rename(parsed.data) : INVALID
  })
  ipcMain.handle(SPEAKER_IDENTITY_IPC.thisIsMe, async (event, raw: unknown): Promise<SpeakerOwnerResult> => {
    deps.assertMainWindow(event)
    if (!deps.requireAuth()) return UNAVAILABLE
    const parsed = SpeakerThisIsMeRequestSchema.safeParse(raw)
    return parsed.success ? service.thisIsMe(parsed.data) : INVALID
  })
  ipcMain.handle(SPEAKER_IDENTITY_IPC.notMe, async (event, raw: unknown): Promise<SpeakerOwnerResult> => {
    deps.assertMainWindow(event)
    if (!deps.requireAuth()) return UNAVAILABLE
    const parsed = SpeakerNotMeRequestSchema.safeParse(raw)
    return parsed.success ? service.notMe(parsed.data) : INVALID
  })
  ipcMain.handle(SPEAKER_IDENTITY_IPC.suggestions, async (event, raw: unknown): Promise<SpeakerSuggestions> => {
    deps.assertMainWindow(event)
    if (!deps.requireAuth()) return NO_SUGGESTIONS
    const parsed = SpeakerSuggestionsRequestSchema.safeParse(raw)
    return parsed.success ? service.suggestions(parsed.data.scope) : NO_SUGGESTIONS
  })
  ipcMain.handle(SPEAKER_IDENTITY_IPC.profiles, async (event, raw: unknown): Promise<SpeakerProfilesResult> => {
    deps.assertMainWindow(event)
    if (raw !== undefined) return UNAVAILABLE
    return service.profiles() // local data only: the user can see and delete it signed out too
  })
  ipcMain.handle(SPEAKER_IDENTITY_IPC.deleteProfile, async (event, raw: unknown): Promise<SpeakerDeleteResult> => {
    deps.assertMainWindow(event)
    const parsed = SpeakerDeleteProfileRequestSchema.safeParse(raw)
    return parsed.success ? service.deleteProfile(parsed.data.name) : INVALID
  })
  ipcMain.handle(SPEAKER_IDENTITY_IPC.forgetAll, async (event, raw: unknown): Promise<SpeakerDeleteResult> => {
    deps.assertMainWindow(event)
    if (raw !== undefined) return INVALID
    return service.forgetAll()
  })
}
