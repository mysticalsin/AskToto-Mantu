import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { redactSecrets } from '@shared/redact'
import { crashDetail } from './infra/observability/crash-taxonomy'
import { createReloadBudget } from './lifecycle/reload-budget'
import { createQuitTrace } from './lifecycle/quit-trace'
import { createFatalHandler } from './lifecycle/fatal-handler'
import { isOrphanScreenSourcesRejection } from './capture-permissions/loopback-grant'
import { applyOverlayChrome } from './features/overlay-state/overlay-state'
import { withoutVerbatimPrefix } from './lifecycle/profile-path'

const indexText = readFileSync(join(__dirname, 'index.ts'), 'utf8')
const indexSource = ts.createSourceFile('index.ts', indexText, ts.ScriptTarget.Latest, true)

function runSource(sourceText: string, globals: Record<string, unknown>): any {
  const compiled = ts.transpileModule(sourceText, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None }
  }).outputText
  const context = vm.createContext({
    URL,
    URLSearchParams,
    // Shares this realm's Error with the lifted code: vm.createContext() otherwise gives the sandbox its
    // own fresh intrinsics, so an outer-realm Error (e.g. a rejected mock's Error) would fail an
    // `err instanceof Error` check inside the sandbox even though it really is one.
    Error,
    ...globals
  })
  vm.runInContext(compiled, context, { timeout: 2_000 })
  return context.result
}

function topLevelFunctionDeclaration(name: string): ts.FunctionDeclaration | undefined {
  return indexSource.statements.find(
    (node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === name
  )
}

function actualFunction(name: string, globals: Record<string, unknown>): (...args: any[]) => any {
  const declaration = topLevelFunctionDeclaration(name)
  expect(declaration, `Actual source function ${name} was not found`).toBeDefined()
  if (!declaration) return () => undefined
  return runSource(`${declaration.getText(indexSource)}\nglobalThis.result = ${name};`, globals)
}

function webContentsOnCallback(target: string, eventName: string): ts.Expression | undefined {
  let callback: ts.Expression | undefined
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.expression.getText(indexSource) === target &&
      node.expression.name.text === 'on' &&
      node.arguments[0]?.getText(indexSource) === `'${eventName}'`
    )
      callback = node.arguments[1]
    ts.forEachChild(node, visit)
  }
  visit(indexSource)
  return callback
}

function actualRendererRecoveryHandlers(globals: Record<string, unknown>): {
  didFinishLoad: () => void
  renderProcessGone: (...args: any[]) => any
} {
  const didFinishLoad = webContentsOnCallback('self.webContents', 'did-finish-load')
  const renderProcessGone = webContentsOnCallback('win.webContents', 'render-process-gone')
  expect(didFinishLoad, 'Actual overlay did-finish-load handler was not found').toBeDefined()
  expect(renderProcessGone, 'Actual overlay render-process-gone handler was not found').toBeDefined()
  if (!didFinishLoad || !renderProcessGone) {
    return { didFinishLoad: () => undefined, renderProcessGone: () => undefined }
  }
  // The handler's automatic-reload branch calls the real reloadOverlay(...) helper — lift it too, so a
  // reload exercises the shipped loadURL + redact + audit wiring instead of a hand-copied stand-in.
  const reloadOverlayDecl = topLevelFunctionDeclaration('reloadOverlay')
  expect(reloadOverlayDecl, 'Actual source function reloadOverlay was not found').toBeDefined()
  const prefix = reloadOverlayDecl ? `${reloadOverlayDecl.getText(indexSource)}\n` : ''
  return runSource(
    `${prefix}globalThis.result = { didFinishLoad: (${didFinishLoad.getText(indexSource)}), renderProcessGone: (${renderProcessGone.getText(indexSource)}) };`,
    globals
  )
}

function actualRendererGoneHandler(globals: Record<string, unknown>): (...args: any[]) => any {
  return actualRendererRecoveryHandlers(globals).renderProcessGone
}

describe('exclusive onboarding renderer recovery', () => {
  it('reloads an exclusive onboarding renderer with the parser-time shell flag', () => {
    const recoveryUrl = actualFunction('overlayRendererUrl', {
      __dirname: '/fixture',
      join: (...parts: string[]) => parts.join('/'),
      pathToFileURL: (path: string) => ({ href: `file://${path}` }),
      onboardingExclusiveLive: () => true,
      devEnv: () => undefined,
      process: { env: {} }
    })()

    expect(recoveryUrl).toBe('file:///renderer/index.html?exclusiveOnboarding=1')

    // Real BrowserWindow#loadURL returns a Promise; M2-0037 now observes it (`.catch(...)` on the result).
    const loadURL = vi.fn(() => Promise.resolve())
    const revokeForLifecycleEvent = vi.fn()
    const win = {
      isDestroyed: () => false,
      loadURL,
      webContents: { id: 1 }
    }
    const selfOwner = { window: win, webContents: win.webContents, webContentsId: win.webContents.id }
    const showForExclusiveOnboarding = vi.fn()
    const applyExclusiveOnboardingStage = vi.fn(() => true)
    const hardStopInputSession = vi.fn()
    const hardStopMeetingCapture = vi.fn()
    const gone = actualRendererGoneHandler({
      mainLog: { error: vi.fn() },
      auditLog: vi.fn(),
      crashDetail,
      hardStopInputSession,
      hardStopMeetingCapture,
      resetDustConversation: vi.fn(),
      discardActiveLiveSpeakerSession: vi.fn(),
      invalidateCloudSttOwner: vi.fn(),
      setListeningActive: vi.fn(),
      setAudioArmed: vi.fn(),
      setTrayRecording: vi.fn(),
      setRecordingPowerSaveBlock: vi.fn(),
      applyExclusiveOnboardingStage,
      showForExclusiveOnboarding,
      onboardingExclusiveLive: () => true,
      exclusiveStageLive: () => true,
      overlayRendererUrl: () => recoveryUrl,
      redactSecrets,
      listeningActive: true,
      lastPlainAskAt: 1,
      audioArmed: true,
      applyOverlayChrome,
      currentWidth: 1,
      BAR_WIDTH: 600,
      self: win,
      // Captured beside `const self = win`, outside this handler: the actual cached owner survives
      // render-process-gone without reading the destroyed BrowserWindow getter (MQA-340).
      selfOwner,
      commandControl: { revokeForLifecycleEvent },
      responsiveness: { markGone: vi.fn() },
      // M2-0037: within budget — the handler must still reload exactly as before.
      reloadBudget: { onRenderProcessGone: () => 'reload' },
      win
    })

    gone({}, { reason: 'crashed', exitCode: 1 })

    // The crash cancels capture, then the lifted reloadOverlay revokes the outgoing renderer owner.
    expect(hardStopInputSession.mock.calls).toEqual([['cancelled'], ['owner-replaced']])
    expect(hardStopMeetingCapture).toHaveBeenCalledExactlyOnceWith('owner-replaced', 'discard')
    expect(applyExclusiveOnboardingStage).toHaveBeenCalledExactlyOnceWith(win)
    expect(showForExclusiveOnboarding).toHaveBeenCalledExactlyOnceWith(win)
    expect(loadURL).toHaveBeenCalledExactlyOnceWith(recoveryUrl)
    expect(revokeForLifecycleEvent).toHaveBeenCalledExactlyOnceWith('renderer_replaced')
  })
})

describe('render-process-gone reload budget wiring', () => {
  /** Stubs every scenario below needs; each test supplies `reloadBudget` and overrides only what it tests. */
  function baseGlobals(overrides: Record<string, unknown>) {
    const loadURL = vi.fn(() => Promise.resolve())
    const win = { isDestroyed: () => false, loadURL, webContents: { id: 1 } }
    const auditLog = vi.fn()
    const mainLog = { error: vi.fn(), warn: vi.fn() }
    const globals: Record<string, unknown> = {
      mainLog,
      auditLog,
      crashDetail,
      hardStopInputSession: vi.fn(),
      hardStopMeetingCapture: vi.fn(),
      resetDustConversation: vi.fn(),
      discardActiveLiveSpeakerSession: vi.fn(),
      invalidateCloudSttOwner: vi.fn(),
      setListeningActive: vi.fn(),
      setAudioArmed: vi.fn(),
      setTrayRecording: vi.fn(),
      setRecordingPowerSaveBlock: vi.fn(),
      onboardingExclusiveLive: () => false,
      exclusiveStageLive: () => false,
      overlayRendererUrl: () => 'file:///renderer/index.html',
      redactSecrets,
      listeningActive: true,
      lastPlainAskAt: 1,
      audioArmed: true,
      applyOverlayChrome,
      currentWidth: 1,
      BAR_WIDTH: 600,
      self: win,
      selfOwner: { window: win, webContents: win.webContents, webContentsId: 1 },
      commandControl: { revokeForLifecycleEvent: vi.fn() },
      responsiveness: { markGone: vi.fn() },
      win,
      withoutVerbatimPrefix,
      ...overrides
    }
    return { globals, win, loadURL, auditLog, mainLog }
  }

  it('reloads within budget, then halts and opens the recovery surface on the 4th crash inside 60s', () => {
    let t = 0
    const showRenderLoopHaltedDialog = vi.fn().mockResolvedValue(undefined)
    const { globals, loadURL, auditLog } = baseGlobals({
      reloadBudget: createReloadBudget(() => t),
      requireAuth: () => true,
      showRenderLoopHaltedDialog
    })
    const gone = actualRendererGoneHandler(globals)

    gone({}, { reason: 'crashed', exitCode: 1 })
    t = 1
    gone({}, { reason: 'crashed', exitCode: 1 })
    t = 2
    gone({}, { reason: 'crashed', exitCode: 1 })
    expect(loadURL).toHaveBeenCalledTimes(3)
    expect(showRenderLoopHaltedDialog).not.toHaveBeenCalled()

    t = 3
    gone({}, { reason: 'crashed', exitCode: 1 })

    // The budget halted — the 4th crash inside the 60s window must not reload.
    expect(loadURL).toHaveBeenCalledTimes(3)
    expect(auditLog).toHaveBeenCalledWith('app.render_loop_halted', { reason: 'crashed', exitCode: 1 })
    expect(showRenderLoopHaltedDialog).toHaveBeenCalledTimes(1)
    expect(showRenderLoopHaltedDialog.mock.calls[0][0]).toBe('crashed')
    expect(showRenderLoopHaltedDialog.mock.calls[0][1]).toBe(1)
  })

  it('resets the reload budget after did-finish-load stays alive for 30s', () => {
    let t = 0
    const showRenderLoopHaltedDialog = vi.fn().mockResolvedValue(undefined)
    const { globals, loadURL } = baseGlobals({
      reloadBudget: createReloadBudget(() => t),
      requireAuth: () => true,
      showRenderLoopHaltedDialog
    })
    const { didFinishLoad, renderProcessGone } = actualRendererRecoveryHandlers(globals)

    renderProcessGone({}, { reason: 'crashed', exitCode: 1 })
    t = 1
    renderProcessGone({}, { reason: 'crashed', exitCode: 1 })
    t = 2
    renderProcessGone({}, { reason: 'crashed', exitCode: 1 })
    expect(loadURL).toHaveBeenCalledTimes(3)

    t = 3
    didFinishLoad()
    t = 30_003
    renderProcessGone({}, { reason: 'crashed', exitCode: 1 })

    expect(loadURL).toHaveBeenCalledTimes(4)
    expect(showRenderLoopHaltedDialog).not.toHaveBeenCalled()
  })

  it('a clean exit calls neither loadURL nor the recovery dialog', () => {
    const showRenderLoopHaltedDialog = vi.fn().mockResolvedValue(undefined)
    const { globals, loadURL } = baseGlobals({
      reloadBudget: { onRenderProcessGone: () => 'ignore' },
      showRenderLoopHaltedDialog
    })

    actualRendererGoneHandler(globals)({}, { reason: 'clean-exit', exitCode: 0 })

    expect(loadURL).not.toHaveBeenCalled()
    expect(showRenderLoopHaltedDialog).not.toHaveBeenCalled()
  })

  it('ignores a retired renderer without stopping the replacement capture or reloading', () => {
    const { globals, loadURL } = baseGlobals({ self: {} })
    actualRendererGoneHandler(globals)({}, { reason: 'crashed', exitCode: 1 })
    expect(globals.hardStopInputSession).not.toHaveBeenCalled()
    expect(globals.hardStopMeetingCapture).not.toHaveBeenCalled()
    expect(loadURL).not.toHaveBeenCalled()
  })

  it('a rejected reload is caught, redacted and audited as app.error.reload_failed — never an unhandled rejection', async () => {
    const { globals, loadURL, auditLog, mainLog } = baseGlobals({
      reloadBudget: { onRenderProcessGone: () => 'reload' }
    })
    const syntheticKey = 'sk-ant-' + 'x'.repeat(40)
    loadURL.mockImplementation(() => Promise.reject(new Error(`offline near ${syntheticKey}`)))

    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      actualRendererGoneHandler(globals)({}, { reason: 'crashed', exitCode: 1 })
      // The .catch() is already attached synchronously above; let its microtask run before asserting.
      await new Promise((resolve) => setImmediate(resolve))
    } finally {
      process.off('unhandledRejection', unhandled)
    }

    expect(unhandled).not.toHaveBeenCalled()
    expect(mainLog.error).toHaveBeenCalledWith('[renderer-gone] reload failed:', 'offline near [redacted key]')
    expect(auditLog).toHaveBeenCalledWith('app.error.reload_failed', {
      message: 'offline near [redacted key]',
      recoveryStatus: 'unrecovered'
    })
  })

  it("gates the halted dialog's 'Open meetings folder' action on requireAuth(), matching IPC.openPath", async () => {
    const shellOpenPath = vi.fn(() => Promise.resolve(''))
    const getSettings = vi.fn(() => ({ meetingsFolder: '/meetings' }))
    const resolveMeetingsFolder = vi.fn(() => '/meetings/resolved')

    // Locked session: no button rather than one whose click would silently do nothing.
    const lockedDialog = vi.fn().mockResolvedValue(undefined)
    const { globals: lockedGlobals } = baseGlobals({
      reloadBudget: { onRenderProcessGone: () => 'halt' },
      requireAuth: () => false,
      showRenderLoopHaltedDialog: lockedDialog,
      shell: { openPath: shellOpenPath },
      getSettings,
      resolveMeetingsFolder
    })
    actualRendererGoneHandler(lockedGlobals)({}, { reason: 'crashed', exitCode: 1 })
    expect(lockedDialog.mock.calls[0][4].openMeetingsFolder).toBeUndefined()

    // Authorized session: the button's action really does shell.openPath(resolveMeetingsFolder(getSettings())).
    const unlockedDialog = vi.fn().mockResolvedValue(undefined)
    const { globals: unlockedGlobals } = baseGlobals({
      reloadBudget: { onRenderProcessGone: () => 'halt' },
      requireAuth: () => true,
      showRenderLoopHaltedDialog: unlockedDialog,
      shell: { openPath: shellOpenPath },
      getSettings,
      resolveMeetingsFolder
    })
    actualRendererGoneHandler(unlockedGlobals)({}, { reason: 'crashed', exitCode: 1 })
    const actions = unlockedDialog.mock.calls[0][4]
    // Not toBeInstanceOf(Function): the lifted code's closure is a Function from the vm sandbox's own
    // realm, not this file's — typeof is realm-agnostic.
    expect(typeof actions.openMeetingsFolder).toBe('function')

    await actions.openMeetingsFolder()
    expect(getSettings).toHaveBeenCalled()
    expect(resolveMeetingsFolder).toHaveBeenCalledWith({ meetingsFolder: '/meetings' })
    expect(shellOpenPath).toHaveBeenCalledWith('/meetings/resolved')
  })
})

describe('onFatal — async relaunch dialog', () => {
  /** Build the production handler with the same first-fatal latch and real dialog-promise ordering. */
  function actualOnFatal(
    globals: Record<string, unknown>
  ): (kind: 'uncaughtException' | 'unhandledRejection', err: unknown) => void {
    return createFatalHandler(globals as unknown as Parameters<typeof createFatalHandler>[0]).onFatal
  }

  /** A `dialog.showMessageBox` whose promise the test resolves itself, plus the `persistCrash`/`exitAndRelaunch`/`win`
   *  stubs the lifted `onFatal`/`showFatalDialog` need. */
  function pendingDialogGlobals(overrides: Record<string, unknown> = {}) {
    let resolveDialog!: (result: { response: number }) => void
    const showMessageBox = vi.fn(
      (..._args: unknown[]) =>
        new Promise<{ response: number }>((resolve) => {
          resolveDialog = resolve
        })
    )
    const persistCrash = vi.fn()
    const win = {}
    const mainLog = { warn: vi.fn() }
    const quitTrace = overrides.quitTrace ?? createQuitTrace(false, () => undefined)
    const globals: Record<string, unknown> = {
      persistCrash,
      dialog: { showMessageBox },
      exitAndRelaunch: vi.fn(),
      platform: 'darwin',
      showMessageBox: (options: unknown) => (win ? showMessageBox(win, options) : showMessageBox(options)),
      warnCaptureRefusal: () =>
        mainLog.warn('[capture] desktopCapturer rejected a screen-source request (Screen Recording not in effect)'),
      win,
      quitTrace,
      isOrphanScreenSourcesRejection,
      mainLog,
      process: { platform: 'darwin' },
      ...overrides
    }
    return {
      globals,
      showMessageBox,
      persistCrash,
      win,
      mainLog,
      quitTrace,
      resolve: (response: number) => resolveDialog({ response })
    }
  }

  // M2-0429: Electron's own orphan "Failed to get sources." rejection for a refused macOS capture used to
  // write a crash-*.log and an app.crash audit line on every denied Listen start.
  it('a refused macOS screen-source request is logged, never persisted as a crash', () => {
    const { globals, showMessageBox, persistCrash, mainLog } = pendingDialogGlobals()
    const onFatal = actualOnFatal(globals)

    onFatal('unhandledRejection', 'Failed to get sources.')

    expect(persistCrash).not.toHaveBeenCalled()
    expect(showMessageBox).not.toHaveBeenCalled()
    expect(mainLog.warn).toHaveBeenCalledOnce()
  })

  it('benign teardown errors (Object has been destroyed, EPIPE, SenderRefusal) never write crash logs or pop crash dialogs', () => {
    const warnBenignTeardown = vi.fn()
    const { globals, showMessageBox, persistCrash } = pendingDialogGlobals({ warnBenignTeardown })
    const onFatal = actualOnFatal(globals)

    onFatal('uncaughtException', new TypeError('Object has been destroyed'))
    onFatal('uncaughtException', new Error('write EPIPE'))
    onFatal('unhandledRejection', new Error('SenderRefusal: IPC refused: signed-out'))

    expect(persistCrash).not.toHaveBeenCalled()
    expect(showMessageBox).not.toHaveBeenCalled()
    expect(warnBenignTeardown).toHaveBeenCalledTimes(3)
  })

  it('returns while the relaunch dialog is still pending, parented to win', () => {
    const { globals, showMessageBox, persistCrash, win } = pendingDialogGlobals()
    const onFatal = actualOnFatal(globals)

    onFatal('uncaughtException', new Error('boom'))

    // onFatal is synchronous and returns immediately: showFatalDialog only reaches its first `await` after
    // showMessageBox has already been called, so the assertion below runs before that promise settles.
    expect(persistCrash).toHaveBeenCalledExactlyOnceWith('uncaughtException', expect.stringContaining('boom'), 'boom')
    expect(showMessageBox).toHaveBeenCalledExactlyOnceWith(
      win,
      expect.objectContaining({ buttons: ['Relaunch Métis', 'Continue'] })
    )
  })

  it('calls exitAndRelaunch when the user picks "Relaunch Métis" (response 0)', async () => {
    const exitAndRelaunch = vi.fn()
    const { globals, resolve } = pendingDialogGlobals({ exitAndRelaunch })
    const onFatal = actualOnFatal(globals)

    onFatal('uncaughtException', new Error('boom'))
    resolve(0)
    await new Promise((r) => setImmediate(r))

    expect(exitAndRelaunch).toHaveBeenCalledOnce()
  })

  it('does not call exitAndRelaunch when the user picks "Continue" (response 1)', async () => {
    const exitAndRelaunch = vi.fn()
    const { globals, resolve } = pendingDialogGlobals({ exitAndRelaunch })
    const onFatal = actualOnFatal(globals)

    onFatal('uncaughtException', new Error('boom'))
    resolve(1)
    await new Promise((r) => setImmediate(r))

    expect(exitAndRelaunch).not.toHaveBeenCalled()
  })

  it('a second uncaughtException calls persistCrash again but opens no second dialog', () => {
    const { globals, showMessageBox, persistCrash } = pendingDialogGlobals()
    const onFatal = actualOnFatal(globals)

    onFatal('uncaughtException', new Error('first'))
    onFatal('uncaughtException', new Error('second'))

    expect(persistCrash).toHaveBeenCalledTimes(2)
    expect(showMessageBox).toHaveBeenCalledTimes(1)
  })

  it('traces fatal persistence and dialog return without changing the first-fatal branch', async () => {
    const lines: string[] = []
    const quitTrace = createQuitTrace(true, (line) => lines.push(line))
    const { globals, showMessageBox, resolve } = pendingDialogGlobals({ quitTrace })
    const onFatal = actualOnFatal(globals)
    quitTrace.requestQuit()

    onFatal('uncaughtException', new Error('first'))
    onFatal('uncaughtException', new Error('second'))

    expect(showMessageBox).toHaveBeenCalledOnce()
    expect(lines.map((line) => line.replace('[METIS_QUIT_TRACE] ', ''))).toEqual([
      'FATAL_UNCAUGHT_DURING_QUIT',
      'FATAL_PERSIST_RETURNED',
      'FATAL_FIRST_DIALOG',
      'FATAL_DIALOG_CALL_ENTER',
      'FATAL_DIALOG_CALL_RETURNED',
      'FATAL_UNCAUGHT_DURING_QUIT',
      'FATAL_PERSIST_RETURNED',
      'FATAL_ALREADY_HANDLED'
    ])

    resolve(1)
    await new Promise((done) => setImmediate(done))
    expect(lines.at(-1)).toBe('[METIS_QUIT_TRACE] FATAL_DIALOG_SETTLED')
  })

  it('does not label an ordinary fatal dialog as a quit-phase event', () => {
    const lines: string[] = []
    const quitTrace = createQuitTrace(true, (line) => lines.push(line))
    const { globals, showMessageBox } = pendingDialogGlobals({ quitTrace })
    const onFatal = actualOnFatal(globals)

    onFatal('uncaughtException', new Error('ordinary runtime failure'))

    expect(showMessageBox).toHaveBeenCalledOnce()
    expect(lines).toEqual([])
  })

  it('an unhandledRejection persists the crash but never opens the dialog', () => {
    const { globals, showMessageBox, persistCrash } = pendingDialogGlobals()
    const onFatal = actualOnFatal(globals)

    onFatal('unhandledRejection', 'a rejected promise reason')

    expect(persistCrash).toHaveBeenCalledExactlyOnceWith(
      'unhandledRejection',
      'a rejected promise reason',
      'a rejected promise reason'
    )
    expect(showMessageBox).not.toHaveBeenCalled()
  })

  it('records an unhandled rejection during quit without taking the dialog branch', () => {
    const lines: string[] = []
    const quitTrace = createQuitTrace(true, (line) => lines.push(line))
    const { globals, showMessageBox } = pendingDialogGlobals({ quitTrace })
    const onFatal = actualOnFatal(globals)
    quitTrace.requestQuit()

    onFatal('unhandledRejection', new Error('private rejection detail'))

    expect(showMessageBox).not.toHaveBeenCalled()
    expect(lines.map((line) => line.replace('[METIS_QUIT_TRACE] ', ''))).toEqual([
      'FATAL_REJECTION_DURING_QUIT',
      'FATAL_PERSIST_RETURNED'
    ])
  })
})
