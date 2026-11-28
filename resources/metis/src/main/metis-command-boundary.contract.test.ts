import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { sourceIndexOf } from '../../scripts/lib/source-layout'
import { readModuleSource } from '../test-helpers/module-source'

function readAppSurface(): string {
  const parts = ['AppGates', 'useOverlayChrome', 'useGlobalHotkeys', 'BarContainer']
  return parts
    .map((name) => readModuleSource(__dirname, `../renderer/src/features/bar/${name}`).text)
    .concat(readModuleSource(__dirname, '../renderer/src/App').text)
    .join('\n')
    .replace(/\r\n/g, '\n')
}

const main = readFileSync(join(__dirname, 'index.ts'), 'utf8')
const asrFeed = readModuleSource(__dirname, './ipc/asr-feed-ipc').text
const preload = readFileSync(join(__dirname, '../preload/index.ts'), 'utf8')
const ipc = readFileSync(join(__dirname, '../shared/ipc.ts'), 'utf8')
const app = readAppSurface()

function between(source: string, start: string, end: string): string {
  const from = sourceIndexOf(source, start)
  expect(from, `missing start marker: ${start}`).toBeGreaterThan(-1)
  const to = sourceIndexOf(source, end, from + 1)
  expect(to, `missing end marker: ${end}`).toBeGreaterThan(-1)
  return source.slice(from, to)
}

/**
 * The ownership guard must lead straight to the revoke. Only comments and owner-replacement teardown of
 * the meeting capture and input session (plain hardStop*('literal'[, 'literal']) calls) may sit between
 * them: no other statement, branch, or return.
 */
function guardedRevoke(event: string): RegExp {
  const teardown = String.raw`(?:\/\/[^\n]*\s*|hardStop(?:MeetingCapture|InputSession)\('[a-z-]+'(?:, '[a-z-]+')?\)\s*)*`
  return new RegExp(
    String.raw`if \(win !== self\) return\s*` +
      teardown +
      String.raw`commandControl\.revokeForLifecycleEvent\('` +
      event +
      String.raw`'\)`
  )
}

describe('Cap2 command authority boundary', () => {
  it('exposes only sanitized command state plus id-and-nonce confirmation controls', () => {
    expect(preload).not.toContain('metisCommandIngest')
    expect(ipc).not.toContain('metisCommandIngest')
    expect(preload).not.toContain('metisCommandStop')
    expect(preload).toContain('onMetisCommandState')
    expect(preload).toContain('confirmMetisCommand')
    expect(preload).toContain('cancelMetisCommand')
    expect(ipc).toContain('metisCommandState')
    expect(ipc).toContain('metisCommandConfirm')
    expect(ipc).toContain('metisCommandCancel')
    expect(preload).not.toContain('executeDesktopAction')
  })

  it('guards command confirmation IPC with the main-window top-frame boundary', () => {
    const confirm = between(main, 'ipcMain.handle(IPC.metisCommandConfirm', 'ipcMain.handle(IPC.metisCommandCancel')
    expect(confirm).toContain('assertMainWindow(e)')
    expect(confirm).toContain('commandControl.confirm')
    expect(confirm).not.toContain('request')
  })

  it('requires main-process auth, Listen entitlement and a visible focused command owner at confirmation', () => {
    const setup = between(
      main,
      'const commandControl = new CommandConfirmation({',
      '// Electron can dispatch an invoke'
    )
    expect(setup).toContain('isAuthenticated: requireAuth')
    expect(setup).toContain("operatorGate('listen').allowed")
    expect(setup).toContain('getOwner: () => win')
    expect(setup).toContain('isOnboardingExclusive: () => onboardingExclusiveLive() || islandResting')
    expect(main).toContain('commandControl.initialize(powerMonitor, initLogging, mainLog)')
  })

  it('revokes pending authority when the window loses focus, hides, auth clears, locks, or suspends', () => {
    expect(main).toContain('commandControl.onWindowBlurred(win === self, parkRightEdgeReaderOnBlur)')
    expect(main).toContain('commandControl.onWindowHidden(win === self)')
    expect(main).toContain("commandControl.wrapLifecycleListener('auth_session_cleared', revokePrivilegedSurface)")
    // The quit helper owns the will-quit listener; main injects the real authority wrapper at composition.
    expect(main).toContain(
      'wrapLifecycleListener: (name, listener) => commandControl.wrapLifecycleListener(name, listener)'
    )
  })

  it('revokes command authority when the owning window or renderer is replaced', () => {
    expect(main).toContain('const self = win')
    const closed = between(main, "win.on('closed', () =>", 'installLinkPolicy(win.webContents)')
    expect(closed).toMatch(guardedRevoke('window_closed'))
    const rendererGone = between(
      main,
      "win.webContents.on('render-process-gone', (_e, details) => {",
      'const rendererUrl = overlayRendererUrl()'
    )
    expect(rendererGone).toMatch(guardedRevoke('renderer_replaced'))
    // M2-0037: the destroyed-check guard now leads into the reload-budget decision (reload / halt / ignore)
    // rather than reloading unconditionally — assert order, not exact adjacency, so that branch can grow.
    const destroyedGuard = rendererGone.indexOf('if (win !== self || self.isDestroyed()) return')
    const reload = rendererGone.indexOf('reloadOverlay(self)')
    expect(destroyedGuard).toBeGreaterThan(-1)
    expect(reload).toBeGreaterThan(destroyedGuard)
  })

  it('revokes command authority during replay handoff without letting retired-window close revoke the successor', () => {
    const handoff = between(
      main,
      'function replaceTransparentOverlayWithExclusiveOnboarding(): void {',
      '/** Exclusive hero hold'
    )
    const replacementReady = handoff.indexOf('coversExclusiveOnboardingDisplay(replacement, replacementDisplay)')
    const revokeForHandoff = handoff.indexOf("commandControl.revokeForLifecycleEvent('window_replaced')")
    const retireWindow = handoff.indexOf('dying.destroy()')
    expect(replacementReady).toBeGreaterThan(-1)
    expect(revokeForHandoff).toBeGreaterThan(replacementReady)
    expect(retireWindow).toBeGreaterThan(revokeForHandoff)

    const closed = between(main, "win.on('closed', () =>", 'installLinkPolicy(win.webContents)')
    const retiredGuard = closed.indexOf('if (win !== self) return')
    const revokeOnCurrentClose = closed.indexOf("commandControl.revokeForLifecycleEvent('window_closed')")
    expect(retiredGuard).toBeGreaterThan(-1)
    expect(revokeOnCurrentClose).toBeGreaterThan(retiredGuard)
  })

  it('keeps the Metis command hotkey separate from meeting Listen', () => {
    expect(ipc).toContain("'metis-command'")
    expect(main).toContain("'metis-command': () => sendHotkey('metis-command')")
    expect(app).toContain("a === 'metis-command'")
    expect(app).toMatch(/else if \(a === 'toggle-listen'\) toggleListen\(\)/)
    expect(app).toMatch(
      /else if \(a === 'metis-command'\) \{\s*(?:setCommandMicPanelOpen\(true\)\s*)?rightEdgeDismissalLockRef\.current = reduceRightEdgeDismissalLock\(rightEdgeDismissalLockRef\.current,\s*\{\s*type:\s*'metis-command'\s*\}\)\s*setRightEdgeDockDismissed\(false\)\s*dispatchAutoHide\(\{\s*type:\s*'reveal-now'\s*\}\)\s*setCollapsed\(false\)\s*\}/
    )
  })

  it('keeps cloud STT transcript-only because renderer PCM has no hardware provenance', () => {
    const callbacks = between(main, 'onFinal: (line) => {', 'onError: (message, info) => {')
    expect(callbacks).toMatch(/if \(!isCurrentCloudSttOwner\(owner, e\.sender\)\) return/)
    expect(callbacks).toMatch(/e\.sender\.send\(IPC\.cloudSttFinal, line\)/)
    expect(callbacks).toMatch(/e\.sender\.send\(IPC\.cloudSttInterim, \{ channel, text \}\)/)
    expect(callbacks).not.toContain('ingestMetisCommandFromAsr')
    expect(main).not.toContain('ingestMetisCommandFromAsr')
  })

  it('keeps native ASR transcript-only so delayed local decodes cannot command-execute', () => {
    const para = between(asrFeed, 'ipcMain.handle(IPC.parakeetFeed', 'ipcMain.handle(IPC.appleSpeechFeed')
    expect(para).toMatch(/p\.speaker === 'you'/)
    expect(para).not.toContain('ingestMetisCommandFromAsr')
    const apple = between(asrFeed, 'ipcMain.handle(IPC.appleSpeechFeed', 'ipcMain.handle(IPC.speakerEmbed')
    expect(apple).toMatch(/p\.speaker === 'you'/)
    expect(apple).not.toContain('ingestMetisCommandFromAsr')
  })

  it('does not open a second always-on microphone stream or render its competing status chip', () => {
    expect(app).not.toContain('startMetisCommandEar')
    expect(app).not.toContain('data-metis-command-ear-chip')
    expect(app).not.toContain('CommandListeningPill')
  })
})

describe('V04 confirmation card boundary', () => {
  const host = readModuleSource(join(__dirname, '../renderer/src/components'), './CommandProposalHost').text
  const register = readModuleSource(__dirname, './metis-command-register').text
  const control = readModuleSource(__dirname, './command-control').text
  const confirmation = readModuleSource(__dirname, './command-confirmation').text

  it('keeps the card host as the one renderer place that confirms, and mounts it in App without a pill', () => {
    expect(host).toContain('window.toto.confirmMetisCommand(')
    expect(app).not.toContain('confirmMetisCommand(')
    expect(app).toContain('<CommandProposalHost state={commandState} />')
    expect(app).not.toContain('CommandListeningPill')
  })

  it('sends the card only the opaque capability plus main-built preview, never a request or transcript', () => {
    const getState = between(control, '  getState(): CommandControlState {', '  async confirm(')
    expect(getState).toContain('preview: proposal.display.preview')
    expect(getState).not.toMatch(/request|transcript/)
  })

  it('routes a runtime proposal through the preflight, and re-checks after Return and before dispatch', () => {
    expect(register).toContain('.proposeChecked(')
    expect(register).not.toMatch(/commandControl\??\.propose\(/)
    const confirm = between(control, '  async confirm(', '  async cancel(')
    const policy = confirm.indexOf('policyAllows')
    const preflight = confirm.indexOf("runPreflight(proposal.request, 'confirm')")
    const release = confirm.indexOf("release('confirmed')")
    const execute = confirm.indexOf('this.deps.execute(')
    expect(policy).toBeGreaterThan(-1)
    expect(preflight).toBeGreaterThan(policy)
    expect(release).toBeGreaterThan(preflight)
    expect(execute).toBeGreaterThan(release)
  })

  it('enforces the 300 ms Return guard in main by default, so a renderer cannot skip it', () => {
    expect(confirmation).toContain('minConfirmDelayMs: deps.minConfirmDelayMs ?? COMMAND_RETURN_GUARD_MS')
  })

  it('wires one production composition into the confirmation, with the recovery IPC behind the main-window check', () => {
    expect(main).toMatch(/createCommandConfirmRuntime\(\{[\s\S]*?showForConfirm:/)
    expect(main).toContain('...commandConfirm.deps,')
    expect(main).toContain('registerCommandConfirmIpc(ipcMain, assertMainWindow, commandConfirm, () => win)')
    const ipcSource = readModuleSource(__dirname, './ipc/command-confirm-ipc').text
    expect(ipcSource).toMatch(/assertMainWindow\(event\)\s*return runtime\.takeRecoveryNotices\(\)/)
    // G33: the task-card IPC registers here too, behind the same main-window check.
    expect(ipcSource).toContain('registerTaskCardIpc(ipcMain, assertMainWindow, runtime.taskCards, getWindow)')
  })
})
