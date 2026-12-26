import type { IpcRenderer } from 'electron'
import { LOCAL_TOOLS_IPC, type LocalToolsApi, type McpClientId } from '../shared/local-tools'
import {
  MEETING_WORKFLOWS_IPC,
  type AutoFilingContext,
  type AutoFilingResolution,
  type AutoFilingRule,
  type CreateVoiceMemoInput,
  type DailyDigestSummary,
  type MeetingDetectionConfig,
  type RecapTemplate,
  type SaveAutoFilingRuleInput,
  type SaveRecapTemplateInput,
  type VoiceMemoRecord
} from '../shared/meeting-workflows'

const EXTERNAL_IMPORT_CHANNELS = {
  scanSources: 'import:scan-sources',
  runZoom: 'import:run-zoom',
  runFolder: 'import:run-folder',
  runDictationArchive: 'import:run-dictation-archive'
} as const

export interface ExternalImportOutcome {
  ok: boolean
  cancelled?: boolean
  imported: number
  skipped: number
  empty?: number
  failed?: number
  expired?: number
  scanned: number
  errors?: string[]
  error?: string
}

export function createNextWavePreloadApi(ipc: IpcRenderer) {
  const localTools: LocalToolsApi = {
    mcpStatus: () => ipc.invoke(LOCAL_TOOLS_IPC.mcpStatus),
    mcpSetEnabled: (enabled: boolean, port?: number) => ipc.invoke(LOCAL_TOOLS_IPC.mcpSetEnabled, { enabled, port }),
    mcpInstallClient: (clientId: McpClientId) => ipc.invoke(LOCAL_TOOLS_IPC.mcpInstallClient, { clientId }),
    mcpUninstallClient: (clientId: McpClientId) => ipc.invoke(LOCAL_TOOLS_IPC.mcpUninstallClient, { clientId }),
    webhooksList: () => ipc.invoke(LOCAL_TOOLS_IPC.webhooksList),
    webhooksSave: (input) => ipc.invoke(LOCAL_TOOLS_IPC.webhooksSave, input),
    webhooksRemove: (id: string) => ipc.invoke(LOCAL_TOOLS_IPC.webhooksRemove, { id }),
    webhooksTest: (id: string) => ipc.invoke(LOCAL_TOOLS_IPC.webhooksTest, { id }),
    webhooksDeliveries: () => ipc.invoke(LOCAL_TOOLS_IPC.webhooksDeliveries),
    voiceRoutesList: () => ipc.invoke(LOCAL_TOOLS_IPC.voiceRoutesList),
    voiceRoutesSave: (input) => ipc.invoke(LOCAL_TOOLS_IPC.voiceRoutesSave, input),
    voiceRoutesRemove: (id: string) => ipc.invoke(LOCAL_TOOLS_IPC.voiceRoutesRemove, { id }),
    phoneStatus: () => ipc.invoke(LOCAL_TOOLS_IPC.phoneStatus),
    phoneSetEnabled: (enabled: boolean, port?: number) =>
      ipc.invoke(LOCAL_TOOLS_IPC.phoneSetEnabled, { enabled, port }),
    phoneRotatePin: () => ipc.invoke(LOCAL_TOOLS_IPC.phoneRotatePin)
  }

  const meetingWorkflows = {
    getDetectionConfig: (): Promise<MeetingDetectionConfig> => ipc.invoke(MEETING_WORKFLOWS_IPC.getDetectionConfig),
    updateDetectionConfig: async (patch: Partial<MeetingDetectionConfig>): Promise<MeetingDetectionConfig> => {
      const res = await ipc.invoke(MEETING_WORKFLOWS_IPC.updateDetectionConfig, patch)
      if (res && typeof res === 'object' && 'ok' in res) {
        const wrapped = res as { ok: boolean; config?: MeetingDetectionConfig }
        if (!wrapped.ok || !wrapped.config) {
          throw new Error('Could not save call detection setting.')
        }
        return wrapped.config
      }
      return res && typeof res === 'object' && 'config' in res
        ? (res as { config: MeetingDetectionConfig }).config
        : res
    },
    dismissDetectedCall: (callKey: string): Promise<{ ok: boolean }> =>
      ipc.invoke(MEETING_WORKFLOWS_IPC.dismissDetectedCall, { callKey }),
    listRecapTemplates: (): Promise<RecapTemplate[]> => ipc.invoke(MEETING_WORKFLOWS_IPC.listRecapTemplates),
    saveRecapTemplate: async (input: SaveRecapTemplateInput): Promise<RecapTemplate | null> => {
      const res = await ipc.invoke(MEETING_WORKFLOWS_IPC.saveRecapTemplate, input)
      if (res && typeof res === 'object' && 'ok' in res) {
        const wrapped = res as { ok: boolean; template?: RecapTemplate }
        return wrapped.ok ? (wrapped.template ?? null) : null
      }
      return (res as RecapTemplate | null) ?? null
    },
    deleteRecapTemplate: (id: string): Promise<{ ok: boolean }> =>
      ipc.invoke(MEETING_WORKFLOWS_IPC.deleteRecapTemplate, { id }),
    matchRecapTemplate: (title: string): Promise<RecapTemplate | null> =>
      ipc.invoke(MEETING_WORKFLOWS_IPC.matchRecapTemplate, { title }),
    getDefaultRecapTemplate: (): Promise<string | null> => ipc.invoke(MEETING_WORKFLOWS_IPC.getDefaultRecapTemplate),
    setDefaultRecapTemplate: (id: string | null): Promise<unknown> =>
      ipc.invoke(MEETING_WORKFLOWS_IPC.setDefaultRecapTemplate, { id }),
    listAutoFilingRules: (): Promise<AutoFilingRule[]> => ipc.invoke(MEETING_WORKFLOWS_IPC.listAutoFilingRules),
    saveAutoFilingRule: async (input: SaveAutoFilingRuleInput): Promise<AutoFilingRule | null> => {
      const res = await ipc.invoke(MEETING_WORKFLOWS_IPC.saveAutoFilingRule, input)
      if (res && typeof res === 'object' && 'ok' in res) {
        const wrapped = res as { ok: boolean; rule?: AutoFilingRule }
        return wrapped.ok ? (wrapped.rule ?? null) : null
      }
      return (res as AutoFilingRule | null) ?? null
    },
    deleteAutoFilingRule: (id: string): Promise<{ ok: boolean }> =>
      ipc.invoke(MEETING_WORKFLOWS_IPC.deleteAutoFilingRule, { id }),
    resolveAutoFiling: (context: AutoFilingContext): Promise<AutoFilingResolution | null> =>
      ipc.invoke(MEETING_WORKFLOWS_IPC.resolveAutoFiling, context),
    continueMeeting: (input: {
      filePath: string
      transcript: string
      scratchpadNotes?: string[]
      durationMin?: number
      continuedAt?: string
    }): Promise<{ ok: boolean; error?: string }> => ipc.invoke(MEETING_WORKFLOWS_IPC.continueMeeting, input),
    saveScratchpadNotes: (input: {
      filePath: string
      notes: string[]
      timestamp?: string
    }): Promise<{ ok: boolean; error?: string }> => ipc.invoke(MEETING_WORKFLOWS_IPC.saveScratchpadNotes, input),
    createVoiceMemo: async (input: CreateVoiceMemoInput): Promise<VoiceMemoRecord | null> => {
      const res = await ipc.invoke(MEETING_WORKFLOWS_IPC.createVoiceMemo, input)
      if (res && typeof res === 'object' && 'ok' in res) {
        const wrapped = res as { ok: boolean; memo?: VoiceMemoRecord }
        return wrapped.ok ? (wrapped.memo ?? null) : null
      }
      return (res as VoiceMemoRecord | null) ?? null
    },
    listVoiceMemos: (): Promise<VoiceMemoRecord[]> => ipc.invoke(MEETING_WORKFLOWS_IPC.listVoiceMemos),
    deleteVoiceMemo: (id: string): Promise<{ ok: boolean }> =>
      ipc.invoke(MEETING_WORKFLOWS_IPC.deleteVoiceMemo, { id }),
    searchVoiceMemos: (query: string): Promise<VoiceMemoRecord[]> =>
      ipc.invoke(MEETING_WORKFLOWS_IPC.searchVoiceMemos, { query }),
    getDailyDigest: (date?: string): Promise<DailyDigestSummary> =>
      ipc.invoke(MEETING_WORKFLOWS_IPC.getDailyDigest, date ? { date } : {})
  }

  const externalImport = {
    scanSources: (): Promise<{
      ok: boolean
      sources?: { zoomDir: string | null; zoomCount: number; dictationArchivePath: string | null }
      error?: string
    }> => ipc.invoke(EXTERNAL_IMPORT_CHANNELS.scanSources),
    runZoom: (path?: string): Promise<ExternalImportOutcome> =>
      ipc.invoke(EXTERNAL_IMPORT_CHANNELS.runZoom, path ? { path } : undefined),
    runFolder: (path?: string): Promise<ExternalImportOutcome> =>
      ipc.invoke(EXTERNAL_IMPORT_CHANNELS.runFolder, path ? { path } : undefined),
    runDictationArchive: (path?: string): Promise<ExternalImportOutcome> =>
      ipc.invoke(EXTERNAL_IMPORT_CHANNELS.runDictationArchive, path ? { path } : undefined)
  }

  return { localTools, meetingWorkflows, externalImport }
}
