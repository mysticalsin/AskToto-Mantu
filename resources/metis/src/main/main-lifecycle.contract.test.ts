import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { sourceIndexOf } from '../../scripts/lib/source-layout'
import { claimStartup } from './lifecycle/startup-gate'

/**
 * Source-contract tests for the main-process lifecycle findings (MQA-155, MQA-172). Same pattern as
 * index-audit-fixes.contract.test.ts / c-main-fixes.contract.test.ts: index.ts boots Electron at import
 * time, so both seams are lifted out of the raw source and executed here against stubs — the assertions
 * exercise the shipped expression, not merely its shape.
 */
// Normalized to LF: .gitattributes does not pin eol for src/**/*.ts, so a Windows checkout with
// core.autocrlf yields CRLF and every marker below containing a literal \n stops matching. These
// assertions are about the shipped expression, never about how git wrote the line endings.
const indexSrc = readFileSync(join(__dirname, 'index.ts'), 'utf8').replace(/\r\n/g, '\n')

/** Slice the source from `from` up to (excluding) the next occurrence of `to`. Sliced inside each test so
 *  one drifted marker reports as its own failure instead of aborting collection for the whole file. */
function sliceBetween(from: string, to: string): string {
  const start = sourceIndexOf(indexSrc, from)
  expect(start, `marker not found: ${from}`).toBeGreaterThan(-1)
  const end = sourceIndexOf(indexSrc, to, start + 1)
  expect(end, `end marker not found after ${from}: ${to}`).toBeGreaterThan(-1)
  return indexSrc.slice(start, end)
}

describe('MQA-155 — a failed post-sweep source refresh is observed, never fabricated into an app.crash', () => {
  type Deps = {
    sweepExpiredMeetings: (days: number) => Promise<{ deleted: number }>
    getSettings: () => { transcriptRetentionDays: number }
    auditLog: (event: string, detail: unknown) => void
    requestSourceRefresh: () => Promise<void>
    mainLog: { warn: (...args: unknown[]) => void; error: (...args: unknown[]) => void }
  }

  /** Lift the real runRetentionSweep closure and run it — the defect is a MISSING rejection handler, which
   *  only shows up when the refresh actually rejects. */
  const liftSweep = (deps: Deps): (() => void) => {
    // M2-0518: the sweep returns its promise so the boot-work queue holds its slot until it settles.
    const body = sliceBetween(
      'const runRetentionSweep = (): Promise<void> =>',
      "bootWork.run('runRetentionSweep'"
    ).replace('(): Promise<void> =>', '() =>')
    const build = new Function(
      'sweepExpiredMeetings',
      'getSettings',
      'auditLog',
      'requestSourceRefresh',
      'mainLog',
      `${body}\nreturn runRetentionSweep`
    ) as (...args: unknown[]) => () => void
    return build(deps.sweepExpiredMeetings, deps.getSettings, deps.auditLog, deps.requestSourceRefresh, deps.mainLog)
  }

  it('MQA-155 — attaches a rejection handler to the refresh fired after expired meetings are deleted', async () => {
    const failure = new Error('EBUSY: .brain/index.json is locked by the sync client')
    // A stand-in for the promise requestSourceRefresh returns. `void p` does NOT observe p; only an
    // explicit .catch does, so an untouched spy here is exactly the unhandledRejection → persistCrash path.
    const observe = vi.fn((onRejected: (e: unknown) => unknown) => {
      onRejected(failure)
      return Promise.resolve()
    })
    const mainLog = { warn: vi.fn(), error: vi.fn() }
    const requestSourceRefresh = vi.fn(() => ({ catch: observe }) as unknown as Promise<void>)

    liftSweep({
      sweepExpiredMeetings: () => Promise.resolve({ deleted: 2 }),
      getSettings: () => ({ transcriptRetentionDays: 30 }),
      auditLog: vi.fn(),
      requestSourceRefresh,
      mainLog
    })()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(requestSourceRefresh).toHaveBeenCalledTimes(1)
    expect(observe).toHaveBeenCalledTimes(1)
    const logged = [...mainLog.warn.mock.calls, ...mainLog.error.mock.calls].flat().join(' ')
    expect(logged).toContain(failure.message)
  })

  it('MQA-155 — the two fire-and-forget refreshes in ingest.ts observe their rejections too', () => {
    // Same defect shape, same 6-hour blast radius: reconcileMeetingsInBackground's try/catch cannot catch
    // an async rejection, so a bare `void` there re-fabricates a crash record every 60s while fs stays hot.
    const ingestSrc = readFileSync(join(__dirname, 'brain', 'ingest.ts'), 'utf8').replace(/\r\n/g, '\n')
    expect(ingestSrc).not.toMatch(/void requestSourceRefresh\([^)]*\)\s*$/m)
  })
})

describe('MQA-172 — a second launch after a failed boot window recreates it instead of doing nothing', () => {
  /** Run the real claimStartup with the `reveal:` expression lifted from index.ts; hand back the installed handler. */
  const secondInstanceHandler = (reveal: (reason: string, options: { focus?: boolean }) => void): (() => void) => {
    const src = sliceBetween('!claimStartup({', 'argv: handleSmokeReopenProbe')
    const expr = /reveal: (\(\) => reveal\([^\n]*?\)),\s*$/.exec(src.replace(/\n\s*/g, ' ').replace(/, $/, ','))?.[1]
    expect(expr, 'reveal hook in claimStartup call').toBeDefined()
    const hook = new Function('reveal', `return ${expr}`)(reveal) as () => void
    let handler: (() => void) | null = null
    const app = {
      requestSingleInstanceLock: () => true,
      quit: () => {},
      on: (_event: string, fn: (...a: never[]) => void) => {
        handler = fn
      }
    }
    claimStartup({
      app,
      dialog: { showErrorBox: () => {} },
      platform: 'darwin',
      systemVersion: '15.0',
      reveal: hook,
      argv: () => {}
    })
    expect(handler, 'second-instance handler was never registered').not.toBeNull()
    return handler as unknown as () => void
  }

  it('M2-0036 — routes second-instance through the unified explicit reveal path', () => {
    const reveal = vi.fn()

    secondInstanceHandler(reveal)()

    expect(reveal).toHaveBeenCalledWith('second-instance', { focus: true })
  })

  it('M2-0036 — even an already-visible parked hairline is an explicit reopen, not a no-op', () => {
    const reveal = vi.fn()
    secondInstanceHandler(reveal)()
    secondInstanceHandler(reveal)()
    expect(reveal).toHaveBeenCalledTimes(2)
    expect(reveal).toHaveBeenNthCalledWith(2, 'second-instance', { focus: true })
  })

  it('M2-0036 — activate, second-instance, tray, hotkey and notification click all route through reveal()', () => {
    expect(indexSrc).toContain("reveal('activate', { focus: true })")
    expect(indexSrc).toContain("reveal('second-instance', { focus: true })")
    expect(indexSrc).toContain('reveal(reason, { focus: true })')
    expect(indexSrc).toContain("reveal('hotkey', { focus: action === 'ask' })")
    expect(indexSrc).toContain("reveal('notification-click', { focus: false })")
  })

  it('M2-0036 — the reveal wrapper delegates to the one controller instead of reimplementing window show logic', () => {
    const body = sliceBetween('function reveal(reason: RevealReason', 'function handleSmokeReopenProbe')
    expect(body).toContain('revealController.reveal(reason, options)')
    expect(body).not.toMatch(/\.(show|showInactive|focus)\(/)
    expect(body).not.toMatch(/setIgnoreMouseEvents/)
  })

  it('MQA-172 — createWindow() is idempotent, so the boot step cannot orphan a recovered window', () => {
    // ensureWindow() may now run during the async gap between the handler registration and boot's own
    // runStep('createWindow'). Without this guard the boot step would overwrite `win` with a second
    // BrowserWindow, leaving the first visible, always-on-top and unreferenced.
    const head = sliceBetween(
      'function createWindow(targetDisplay?: Electron.Display): void {',
      "applyOverlayChrome({ type: 'clear-minimized' })"
    )
    expect(head).toMatch(/if \(win && !win\.isDestroyed\(\)\) return/)
  })

  it("MQA-172 — a retired window's 'closed' handler cannot mutate its replacement", () => {
    const closed = sliceBetween('const self = win', '// Security: never let model-output')
    const ownerGuard = closed.indexOf('if (win !== self) return')
    const revoke = closed.indexOf("commandControl.revokeForLifecycleEvent('window_closed')")
    expect(ownerGuard).toBeGreaterThan(-1)
    expect(revoke).toBeGreaterThan(ownerGuard)
    expect(closed).toMatch(/win = null/)
    expect(closed).toMatch(/stopOverlayCursorWatch/)
  })

  it('MQA-340 — a destroyed overlay never dereferences its own dead WebContents in the closed callback', () => {
    const closed = sliceBetween('const self = win', '// Security: never let model-output')
    expect(closed).toMatch(/const selfWebContents = self\.webContents/)
    expect(closed).toMatch(/const selfOwner: CloudSttWindowOwner<BrowserWindow, Electron\.WebContents>/)
    expect(closed).toMatch(/webContentsId: selfWebContents\.id/)
    expect(closed).toMatch(/invalidateCloudSttOwner\(selfOwner\)/)
    expect(closed).not.toMatch(/invalidateCloudSttOwner\(self\.webContents\.id\)/)
  })
})

describe('MQA-340 — onboarding durable saves reply before opaque-window replacement', () => {
  it('moves both destructive exclusive-stage transitions out of settings:set and behind separately guarded events', () => {
    const settingsSet = sliceBetween('ipcMain.handle(IPC.settingsSet', 'ipcMain.handle(IPC.settingsRecoverProfile')
    const completionTransition = sliceBetween(
      'const next = setSettingsWithSpeakerPolicy(p)',
      '// Flipping follow-up memory is itself a conversation boundary.'
    )
    expect(completionTransition).not.toMatch(/exitExclusiveOnboardingStage\(\)/)
    expect(completionTransition).not.toMatch(/applyExclusiveOnboardingStage\(win\)/)

    const completionEvent = sliceBetween('ipcMain.on(IPC.onboardingExit', 'ipcMain.handle(IPC.settingsSet')
    // `ipcMain.on` is fire-and-forget; throwing from a stale/unauthorized sender would crash main.
    expect(completionEvent).toMatch(/if \(!isMainWindowSender\(e\)\) return/)
    expect(completionEvent).not.toMatch(/assertMainWindow\(e\)/)
    expect(completionEvent).toMatch(/if \(onboardingExclusiveLive\(\)\) return/)
    expect(completionEvent).toMatch(/exitExclusiveOnboardingStage\(\)/)

    const replayEvent = sliceBetween('ipcMain.on(IPC.onboardingEnter', 'ipcMain.on(IPC.onboardingExit')
    expect(replayEvent).toMatch(/if \(!isMainWindowSender\(e\)\) return/)
    expect(replayEvent).not.toMatch(/assertMainWindow\(e\)/)
    expect(replayEvent).toMatch(/if \(!onboardingExclusiveLive\(\) \|\| recordingPowerSaveBlockerId !== null\) return/)
    // The persisted false value makes onboardingExclusiveLive() true before the opaque replacement;
    // `overlayWindowTransparent` is the actual stage-state guard for a replay request.
    expect(replayEvent).toMatch(/!overlayWindowTransparent/)
    expect(replayEvent).toMatch(/replaceTransparentOverlayWithExclusiveOnboarding\(\)/)
    expect(replayEvent).not.toMatch(/showForExclusiveOnboarding\(win\)/)
  })

  it('refuses an onboarding replay while a meeting is being recorded, before the window swap (Q10, D1-1)', () => {
    const replayEvent = sliceBetween('ipcMain.on(IPC.onboardingEnter', 'ipcMain.on(IPC.onboardingExit')
    // The Settings button is dimmed while listening; this is the main-side backstop for a race. The swap would
    // otherwise hard-stop input capture ('owner-replaced') with no check that a meeting is live.
    const guard = replayEvent.indexOf('recordingPowerSaveBlockerId !== null')
    expect(guard).toBeGreaterThan(-1)
    expect(replayEvent.slice(guard, guard + 80)).toContain('return')
    expect(guard).toBeLessThan(replayEvent.indexOf('replaceTransparentOverlayWithExclusiveOnboarding()'))
  })

  it('recovers a completed opaque onboarding window only when its renderer misses the normal exit handoff', () => {
    const completionTransition = sliceBetween(
      'const next = setSettingsWithSpeakerPolicy(p)',
      '// Flipping follow-up memory is itself a conversation boundary.'
    )
    expect(completionTransition).toMatch(/cur\.onboardingDone === false\s*&&\s*next\.onboardingDone === true/)
    expect(completionTransition).toMatch(/!overlayWindowTransparent/)
    expect(completionTransition).toMatch(/armCompletedOnboardingExitFallback\(win\)/)
    expect(completionTransition).not.toMatch(/exitExclusiveOnboardingStage\(\)/)

    const completionEvent = sliceBetween('ipcMain.on(IPC.onboardingExit', 'ipcMain.handle(IPC.settingsSet')
    const cancel = completionEvent.indexOf('clearCompletedOnboardingExitFallback(win)')
    const exit = completionEvent.indexOf('exitExclusiveOnboardingStage()')
    expect(cancel).toBeGreaterThan(-1)
    expect(exit).toBeGreaterThan(cancel)

    const closed = sliceBetween('const self = win', '// Security: never let model-output')
    expect(closed).toMatch(/clearCompletedOnboardingExitFallback\(self\)/)
  })
})

describe('MQA-345 — constructor swaps keep the retiring renderer trusted until it closes', () => {
  it('defers replacement until the old BrowserWindow closes, without weakening normal IPC sender checks', () => {
    const recreate = sliceBetween('function recreateOverlayWindow(): void {', '/** Exclusive hero hold')
    const closeSubscription = recreate.indexOf("dying.once('closed', finishRecreate)")
    const destroy = recreate.indexOf('dying.destroy()')
    expect(closeSubscription).toBeGreaterThan(-1)
    expect(destroy).toBeGreaterThan(closeSubscription)
    expect(recreate).toMatch(/if \(win === dying\) win = null/)
    expect(recreate).toMatch(/createWindow\(\)/)
    expect(recreate.indexOf('rememberRetiringOverlaySender(dying)')).toBeGreaterThan(-1)
    expect(recreate.indexOf('rememberRetiringOverlaySender(dying)')).toBeLessThan(recreate.indexOf('dying.destroy()'))

    // Queued invokes from the just-retired renderer must remain subject to the same trusted-main-window
    // boundary. Only exact, briefly-retired top-level renderer identities receive teardown-safe defaults;
    // privileged writes still use assertMainWindow against the current live window.
    const retired = sliceBetween('const RETIRING_OVERLAY_IPC_GRACE_MS', 'type CloudSttIpcOwner')
    expect(retired).toMatch(/const RETIRING_OVERLAY_IPC_GRACE_MS = 5_000/)
    expect(retired).toMatch(/new Map<number, RetiringOverlaySender>/)
    expect(retired).toMatch(/contents: Electron\.WebContents/)
    expect(retired).toMatch(/event\.sender !== sender\.contents/)
    expect(retired).toMatch(/frame\.parent === null && frame\.url === sender\.url/)
    expect(retired).toMatch(/sender\.expiresAt <= Date\.now\(\)/)

    const localModels = sliceBetween('ipcMain.handle(IPC.localModelsList', '// MQA-247:')
    const park = sliceBetween('ipcMain.handle(IPC.overlayParkAfterHide', '// Renderer ErrorBoundary')
    const asrIpc = sliceBetween("runStep('asrAssetsIpc'", 'if (onboardingExclusiveLive()) {')
    expect(localModels.indexOf('isRecentlyRetiredOverlaySender(e)')).toBeLessThan(
      localModels.indexOf('assertMainWindow(e)')
    )
    expect(localModels).toMatch(/if \(isRecentlyRetiredOverlaySender\(e\)\) return \[\]/)
    expect(park.indexOf('isRecentlyRetiredOverlaySender(e)')).toBeLessThan(park.indexOf('assertMainWindow(e)'))
    expect(park).toMatch(/if \(isRecentlyRetiredOverlaySender\(e\)\) return/)
    expect(park).toMatch(/force === true/)
    expect(indexSrc.match(/isRecentlyRetiredOverlaySender\(e\)/g)).toHaveLength(2)

    expect(localModels).toMatch(/assertMainWindow\(e\)/)
    expect(park).toMatch(/assertMainWindow\(e\)/)
    expect(asrIpc).toMatch(/registerAsrAssetsIpc/)
    expect(asrIpc).toMatch(/isRecentlyRetiredOverlaySender/)
    expect(asrIpc).toMatch(/assertMainWindow/)
    expect(indexSrc).toMatch(/function parkOverlayAfterHideSpring\(force = false\)/)
  })

  it('keeps Settings usable if an opaque replay replacement cannot be created', () => {
    const handoff = sliceBetween(
      'function replaceTransparentOverlayWithExclusiveOnboarding(): void {',
      '/** Exclusive hero hold, Settings glass, or transparent rest. Hide park is opacity 0. */'
    )
    expect(handoff).toMatch(/screen\.getDisplayMatching\(dying\.getBounds\(\)\)/)
    expect(handoff).toMatch(/try \{\s*createWindow\(replacementDisplay\)/)
    expect(handoff).toMatch(/coversExclusiveOnboardingDisplay\(replacement, replacementDisplay\)/)
    expect(handoff).toMatch(/catch \{[\s\S]*?win = dying/)
    expect(handoff).toMatch(/setSettingsWithSpeakerPolicy\(\{ onboardingDone: true \}\)/)
    expect(handoff).toMatch(/auditLog\('app\.recovery', \{ kind: 'onboarding-replay-replacement-failed' \}\)/)
    expect(handoff).not.toMatch(/throw error/)
    expect(handoff.indexOf('stopExclusiveBoundsWatch()')).toBeLessThan(
      handoff.indexOf('    createWindow(replacementDisplay)\n    const replacement')
    )
  })

  it('never lets a retired renderer crash reconfigure its successor', () => {
    const rendererGone = sliceBetween("win.webContents.on('render-process-gone'", '// FITO-185-N')
    const ownerGuard = rendererGone.indexOf('if (win !== self) return')
    const revoke = rendererGone.indexOf("commandControl.revokeForLifecycleEvent('renderer_replaced')")
    expect(ownerGuard).toBeGreaterThan(-1)
    expect(revoke).toBeGreaterThan(ownerGuard)
    const apply = rendererGone.indexOf('const retainedOwnership = applyExclusiveOnboardingStage(self)')
    const postApplyGuard = rendererGone.indexOf('if (!retainedOwnership && win !== self) return')
    expect(apply).toBeGreaterThan(-1)
    expect(postApplyGuard).toBeGreaterThan(apply)
    expect(rendererGone).toMatch(/showForExclusiveOnboarding\(self\)/)
    expect(rendererGone).toMatch(/reloadOverlay\(self\)/)
    expect(rendererGone).toMatch(/if \(retainedOwnership\) \{[\s\S]*?showForExclusiveOnboarding\(self\)/)
    expect(rendererGone).not.toMatch(/applyExclusiveOnboardingStage\(win\)/)
  })
})

describe('QA blocker 1: asr:bundled is registered before the early onboarding window can ask for it', () => {
  it('registers the ASR asset IPC and runStep ahead of the early exclusive-onboarding createWindow', () => {
    const early = sourceIndexOf(indexSrc, "mainLog.warn('[boot] FITO-185-Z early exclusive window failed:'")
    const asr = sourceIndexOf(indexSrc, "runStep('asrAssetsIpc'")
    const define = sourceIndexOf(indexSrc, 'const runStep = (name: string, fn: () => void): void => {')
    expect(early).toBeGreaterThan(-1)
    expect(define).toBeGreaterThan(-1)
    expect(asr).toBeGreaterThan(define)
    expect(asr).toBeLessThan(early)
    expect(sourceIndexOf(indexSrc, 'withBootFirstShowDeferred(createWindow)')).toBeGreaterThan(asr)
  })
})
