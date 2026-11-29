/**
 * The Home window feature (G51, CAP-27): the Electron binding of the Home runtime, its IPC and the three entry-point
 * hooks index.ts calls (the global shortcut, the tray and the Dock), so index.ts carries one call per entry point and
 * nothing else. Built from createOwnerSessionWiring, which already holds the workspace, conversation and assistant
 * services Home composes.
 */
import { join } from 'node:path'
import { screen, type IpcMain, type IpcMainInvokeEvent } from 'electron'
import type { HomeOpenReason } from '@shared/home'
import type { HomeDisplay } from '@shared/home-geometry'
import { clampToDisplays } from '@shared/display-target'
import { devEnv } from '../../dev-env'
import { readScreenShareSignal } from '../../quiet-policy'
import { readQuietPolicy } from '../../quiet-output'
import { getPublishedSettingsObservation } from '../../settings-observation'
import { getSettings, setSettings } from '../../store'
import { displayTarget } from '../../display-target-runtime'
import { registerDisplayTargetIpc } from '../../ipc/display-target-ipc'
import { registerHomeIpc } from '../../ipc/home-ipc'
import { createHomeWindow } from '../../windows/home-window'
import type { AssistantService } from '../assistants'
import type { ConversationService, WorkspaceService } from '../conversations'
import { createHomeRuntime, type HomeRuntime } from './home-runtime'

export interface HomeWiringDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  assertMainWindow(event: IpcMainInvokeEvent): void
  requireAuth(): boolean
  workspace: WorkspaceService
  conversations: Pick<ConversationService, 'history'>
  assistants: Pick<AssistantService, 'list'>
  /** True while main holds a live listening session. */
  listening(): boolean
  /** Content-free audit: an outcome and an entry-point or channel token. */
  audit(detail: { phase: string; reason?: string }): void
  warn(message: string): void
}

let active: HomeRuntime | null = null

const toHomeDisplay = (d: Electron.Display): HomeDisplay => ({ id: d.id, workArea: { ...d.workArea } })

export function bootstrapHome(deps: HomeWiringDeps): HomeRuntime {
  const devServer = devEnv('ELECTRON_RENDERER_URL')
  let watchingDisplays = false
  // Display changes matter only once Home has been opened; the screen module is ready by then.
  const watchDisplays = (): void => {
    if (watchingDisplays) return
    watchingDisplays = true
    screen.on('display-added', () => runtime.displaysChanged())
    screen.on('display-removed', () => runtime.displaysChanged())
    screen.on('display-metrics-changed', () => runtime.displaysChanged())
  }
  const runtime: HomeRuntime = createHomeRuntime({
    createWindow: (bounds, contentProtection) => {
      watchDisplays()
      return createHomeWindow({
        // F11: wholly inside one display's work area, whatever display the saved or default rect was computed for.
        bounds: clampToDisplays(bounds, screen.getAllDisplays(), displayTarget.current()),
        preload: join(__dirname, '../preload/home.js'),
        devUrl: devServer ? new URL('/home.html', devServer).toString() : null,
        file: join(__dirname, '../renderer/home.html'),
        contentProtection
      })
    },
    displays: () => screen.getAllDisplays().map(toHomeDisplay),
    cursorDisplay: () => toHomeDisplay(displayTarget.current()),
    readSaved: () => getSettings().homeBoundsByDisplay ?? null,
    writeSaved: (next) => void setSettings({ homeBoundsByDisplay: next }),
    contentProtection: () => !devEnv('ASKTOTO_DISABLE_CP') && getSettings().contentProtection,
    canOpen: () => getSettings().onboardingDone === true,
    now: Date.now,
    audit: (event, detail) => deps.audit({ phase: event, ...detail }),
    warn: deps.warn
  })
  registerDisplayTargetIpc({ ipcMain: deps.ipcMain, assertMainWindow: deps.assertMainWindow, target: displayTarget })
  displayTarget.onChange(() => runtime.relocate())
  const published = () => getPublishedSettingsObservation()?.settings ?? null
  registerHomeIpc({
    ipcMain: deps.ipcMain,
    assertMainWindow: deps.assertMainWindow,
    runtime,
    readModel: {
      requireAuth: deps.requireAuth,
      workspace: deps.workspace,
      assistants: deps.assistants,
      mode: () => published()?.mode ?? null,
      quietMode: () => published()?.quietMode ?? 'calls-and-screen-sharing',
      quietPolicy: () => readQuietPolicy(),
      screenShare: () => readScreenShareSignal(),
      listening: deps.listening
    },
    workspace: deps.workspace,
    conversations: deps.conversations,
    denied: (channel) => deps.audit({ phase: 'sender-refused', reason: channel })
  })
  // One selection and one unread state: every workspace change, from any window, reaches Home at once.
  deps.workspace.subscribe(() => runtime.notifyChanged())
  active = runtime
  return runtime
}

/** The global shortcut and the tray: open Home, or focus it when it is already open. */
export function openHome(reason: HomeOpenReason): void {
  active?.open(reason)
}

/** The Dock / app activation: true when Home was open and is now focused (the overlay is then left alone). */
export function homeHandlesActivate(): boolean {
  return active?.activate() ?? false
}

/** After a settings change: the capture setting reaches Home at once, and Home re-reads its role and quiet cues. */
export function syncHomeAfterSettings(): void {
  displayTarget.refresh() // "Show Métis on" is a setting: every window follows it, Home included
  active?.applyContentProtection()
  active?.notifyChanged()
}
