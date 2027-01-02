import { readFile } from 'node:fs/promises'
import { BrowserWindow, dialog, type IpcMain, type IpcMainInvokeEvent } from 'electron'
import { IPC, LicenseConfigPayloadSchema, MemberActivatePayloadSchema, type Settings } from '@shared/ipc'
import type {
  operatorIntegrationsSnapshot as operatorIntegrationsSnapshotFn,
  registeredOperatorMcpServers as registeredOperatorMcpServersFn
} from '../operator-integrations'
import type { checkLicenseGrace as checkLicenseGraceFn, memberLicenseStatus as memberLicenseStatusFn } from '../license'
import { loadHardwareIdentity } from '../license/device'
import { readLicenseCache } from '../license/secret-store'
import { OPERATOR_STATUS_SIGNED_OUT } from './operator-reporting-ipc'

export interface LicenseMemberIpcDeps {
  ipcMain: IpcMain
  assertMainWindow: (event: IpcMainInvokeEvent) => void
  requireAuth: () => boolean
  getSettings: () => Settings
  operatorManaged: (settings: Settings) => boolean
  operatorFundedProviders: () => string[]
  operatorIntegrationsSnapshot: typeof operatorIntegrationsSnapshotFn
  registeredOperatorMcpServers: typeof registeredOperatorMcpServersFn
  checkLicenseGrace: typeof checkLicenseGraceFn
  fetchLicenseConfig: (serverUrl: string) => Promise<unknown>
  identitySnapshot: () => unknown
  activateMemberLicense: (licenseKey: string) => Promise<unknown>
  memberLicenseStatus: typeof memberLicenseStatusFn
  verifyCachedMemberLicense: () => unknown
  importLicenseMetis: (raw: string, source: 'file') => unknown
}

export function registerLicenseMemberIpc(deps: LicenseMemberIpcDeps): void {
  const {
    ipcMain,
    assertMainWindow,
    requireAuth,
    getSettings,
    operatorManaged,
    operatorFundedProviders,
    operatorIntegrationsSnapshot,
    registeredOperatorMcpServers,
    checkLicenseGrace,
    fetchLicenseConfig,
    identitySnapshot,
    activateMemberLicense,
    memberLicenseStatus,
    verifyCachedMemberLicense,
    importLicenseMetis
  } = deps

  // Windows reads the serial number through PowerShell. Only a stored licence needs it without anyone asking, so
  // only then is it read at launch; the handlers below wait for it themselves.
  if (process.platform === 'win32' && readLicenseCache()) void loadHardwareIdentity()

  // Read-only Operator status snapshot for Settings (local settings + in-memory integrations state
  // only, never touches the network). Mirrors licenseStatus's "local settings only" contract.
  ipcMain.handle(IPC.operatorStatus, (e) => {
    assertMainWindow(e)
    if (!requireAuth()) return OPERATOR_STATUS_SIGNED_OUT
    const s = getSettings()
    return {
      configured: operatorManaged(s),
      fundedProviders: operatorFundedProviders(),
      // An auto reporting seat shows as unlicensed here; O12 surfaces its status through operatorReportingStatus.
      tier: s.operatorTier === 'reporting' ? null : s.operatorTier,
      entitlements: s.operatorTier === 'reporting' ? null : s.operatorEntitlements,
      licenseLast4: s.operatorLicenseLast4,
      licenseExpiresAt: s.operatorLicenseExpiresAt,
      // Never the raw credential itself, only whether one exists and its last4.
      integrations: operatorIntegrationsSnapshot().integrations.map((i) => ({
        id: i.id,
        kind: i.kind,
        label: i.label,
        hasCredential: !!i.credential,
        last4: i.credential ? i.credential.slice(-4) : ''
      })),
      mcpServers: registeredOperatorMcpServers().map((m) => ({
        id: m.id,
        kind: m.kind,
        label: m.label,
        tools: m.tools ?? [],
        refused: m.refused
      }))
    }
  })

  // Startup-gate verdict for App.tsx's <LicenseGate/>. Deliberately NOT behind requireAuth():
  // reachable before SSO sign-in so an unlicensed device learns why before burning an SSO round trip.
  ipcMain.handle(IPC.licenseGate, (e) => {
    assertMainWindow(e)
    const verdict = checkLicenseGrace()
    return { gateEnabled: getSettings().licenseGateEnabled, ...verdict }
  })

  // Informational read of GET /license/config for onboarding ActLicense. Reachable before sign-in.
  ipcMain.handle(IPC.licenseConfig, async (e, payload: unknown) => {
    assertMainWindow(e)
    const parsed = LicenseConfigPayloadSchema.safeParse(payload)
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message || 'Invalid input.' }
    return fetchLicenseConfig(parsed.data.serverUrl)
  })

  // Member pass (Phase 5). DTOs only: no JWS, no raw serial, no raw key returned.
  ipcMain.handle(IPC.identitySnapshot, async (e) => {
    assertMainWindow(e)
    await loadHardwareIdentity()
    return identitySnapshot()
  })

  ipcMain.handle(IPC.memberLicenseActivate, async (e, payload: unknown) => {
    assertMainWindow(e)
    const parsed = MemberActivatePayloadSchema.safeParse(payload)
    await loadHardwareIdentity()
    if (!parsed.success) {
      const status = memberLicenseStatus()
      return { ok: false, error: 'invalid', status: { ...status, error: 'invalid' } }
    }
    return activateMemberLicense(parsed.data.licenseKey)
  })

  ipcMain.handle(IPC.memberLicenseStatus, async (e) => {
    assertMainWindow(e)
    await loadHardwareIdentity()
    return memberLicenseStatus()
  })

  ipcMain.handle(IPC.memberLicenseVerifyCached, async (e) => {
    assertMainWindow(e)
    await loadHardwareIdentity()
    return verifyCachedMemberLicense()
  })

  ipcMain.handle(IPC.memberLicenseImportFile, async (e) => {
    assertMainWindow(e)
    await loadHardwareIdentity()
    const win = BrowserWindow.fromWebContents(e.sender)
    const dialogOpts: Electron.OpenDialogOptions = {
      title: 'Choose a license.metis file',
      filters: [{ name: 'Métis license', extensions: ['metis'] }],
      properties: ['openFile']
    }
    const picked = win ? await dialog.showOpenDialog(win, dialogOpts) : await dialog.showOpenDialog(dialogOpts)
    if (picked.canceled || !picked.filePaths[0]) {
      const status = memberLicenseStatus()
      return { ok: false, error: 'invalid', status }
    }
    let raw = ''
    try {
      raw = await readFile(picked.filePaths[0], 'utf8')
    } catch {
      const status = memberLicenseStatus()
      return { ok: false, error: 'invalid', status: { ...status, error: 'invalid' } }
    }
    return importLicenseMetis(raw, 'file')
  })
}
