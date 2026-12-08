import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import {
  DetectApiKeyPayloadSchema,
  IPC,
  ProviderIdSchema,
  SaveNoteSchema,
  type Settings
} from '@shared/ipc'
import type { ProviderId } from '@shared/providers'
import type { detectAndFetchModels as detectAndFetchModelsFn } from '../api-key-detect'

export interface CloudSttLangOwner {
  webContentsId: number
  generation: number
  captureId?: string
}

export interface ProviderUtilityIpcDeps {
  ipcMain: IpcMain
  assertMainWindow: (event: IpcMainInvokeEvent) => void
  requireAuth: () => boolean
  getSettings: () => Settings
  getAllowedProviders: () => string[] | null
  providerBaseUrl: (id: ProviderId, settings: Settings) => string
  testApiKey: (provider: ProviderId, key: string) => Promise<{ ok: boolean; error?: string }>
  detectAndFetchModels: typeof detectAndFetchModelsFn
  listDustAgents: () => Promise<{ ok: boolean; agents?: unknown[]; error?: string }>
  isTransient: (error: unknown) => boolean
  nextBackoff: (attempt: number) => number
  isDustAuthError: (error: unknown) => boolean
  refreshDustOAuthSession: () => Promise<{ ok: boolean; token?: string }>
  detectCli: (provider: ProviderId) => unknown
  getCloudSttIpcOwner: () => CloudSttLangOwner | null
  isCurrentCloudSttOwner: (owner: CloudSttLangOwner, sender: { id: number; isDestroyed: () => boolean }) => boolean
  cloudSttRequestBelongsToOwner: (ownerCaptureId: string | undefined, requestCaptureId: unknown) => boolean
  updateCloudSttLiveLanguage: (asrLanguage?: string, pinnedLang?: string | null) => void
  asrImportModelState: () => Promise<unknown>
  getAnswerCacheStats: () => Promise<unknown>
  clearAnswerCache: () => Promise<void>
  saveNoteWithEffects: (note: ReturnType<typeof SaveNoteSchema.parse>) => Promise<{ path: string }>
}

export function registerProviderUtilityIpc(deps: ProviderUtilityIpcDeps): void {
  const {
    ipcMain,
    assertMainWindow,
    requireAuth,
    getSettings,
    getAllowedProviders,
    providerBaseUrl,
    testApiKey,
    detectAndFetchModels,
    listDustAgents,
    isTransient,
    nextBackoff,
    isDustAuthError,
    refreshDustOAuthSession,
    detectCli,
    getCloudSttIpcOwner,
    isCurrentCloudSttOwner,
    cloudSttRequestBelongsToOwner,
    updateCloudSttLiveLanguage,
    asrImportModelState,
    getAnswerCacheStats,
    clearAnswerCache,
    saveNoteWithEffects
  } = deps

  ipcMain.handle(IPC.detectApiKey, (e, payload: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    const parsed = DetectApiKeyPayloadSchema.parse(payload)
    const settings = getSettings()
    return detectAndFetchModels(parsed.key, {
      allowedProviders: getAllowedProviders(),
      baseUrlFor: (id) => providerBaseUrl(id, settings),
      testProvider: (provider, key) => testApiKey(provider, key)
    })
  })

  ipcMain.handle(IPC.dustListAgents, async (e) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    let r = await listDustAgents()
    for (let i = 0; !r.ok && isTransient(r.error) && i < 3; i++) {
      await new Promise((res) => setTimeout(res, nextBackoff(i)))
      r = await listDustAgents()
    }
    if (r.ok) return r
    if (isDustAuthError(r.error) && getSettings().dustSessionOrigin === 'oauth') {
      const fresh = await refreshDustOAuthSession()
      if (!fresh.ok || !fresh.token) return r
      return await listDustAgents()
    }
    if (isTransient(r.error)) return { ok: false, error: 'Could not reach Dust. Check your connection and try again.' }
    return r
  })

  ipcMain.handle(IPC.cliDetect, (e, provider: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    const parsed = ProviderIdSchema.safeParse(provider)
    return detectCli(parsed.success ? parsed.data : 'claude-cli')
  })

  ipcMain.handle(IPC.cloudSttUpdateLang, (e, payload: unknown) => {
    assertMainWindow(e)
    const owner = getCloudSttIpcOwner()
    if (!owner || !isCurrentCloudSttOwner(owner, e.sender)) return
    const p = (payload ?? {}) as { asrLanguage?: string; pinnedLang?: string | null; captureId?: unknown }
    if (!cloudSttRequestBelongsToOwner(owner.captureId, p.captureId)) return
    updateCloudSttLiveLanguage(p.asrLanguage, p.pinnedLang)
  })

  // High-accuracy transcription model readiness metadata (paths stay in main).
  ipcMain.handle(IPC.asrModelState, async (e) => {
    assertMainWindow(e)
    return asrImportModelState()
  })

  ipcMain.handle(IPC.answerCacheStats, async (e) => {
    assertMainWindow(e)
    if (!requireAuth()) return { entries: 0, hits: 0, estimatedTokensSaved: 0 }
    return getAnswerCacheStats()
  })

  ipcMain.handle(IPC.answerCacheClear, async (e) => {
    assertMainWindow(e)
    if (!requireAuth()) return
    await clearAnswerCache()
  })

  ipcMain.handle(IPC.saveNote, async (e, raw) => {
    assertMainWindow(e)
    if (!requireAuth()) throw new Error('Not signed in.')
    return { path: (await saveNoteWithEffects(SaveNoteSchema.parse(raw))).path }
  })
}
