/**
 * cli-card-flow.ts — the Claude Code / Codex connect flows of the Settings CLI cards, moved out of AiSection.tsx so
 * they can be driven without a DOM. A flow talks to main through `api`, writes card state through `write`, and
 * reports a proven connection through `onConnected`; it holds no React state itself.
 */
import { canShowConnected, nextCliSetupStep } from '@shared/cli-setup-status'
import type { ProviderId } from '@shared/providers'

export type CliId = 'claude-cli' | 'codex-cli'

export type CliCardState = {
  phase:
    | 'idle'
    | 'confirming'
    | 'installing'
    | 'waiting-for-login'
    | 'setup-opened'
    | 'connecting'
    | 'done'
    | 'error'
    | 'install-error'
  msg: string | null
  version: string | null
  binaryPresent?: boolean
  testOk?: boolean
}

export type CliFlowApi = Pick<Window['toto'], 'cliDetect' | 'cliInstall' | 'cliSetup' | 'cliTest' | 'cliLogin'>

export interface CliCardFlowDeps {
  /** Read lazily so a flow can be created during render before the preload bridge is touched. */
  api: () => CliFlowApi
  write: (id: CliId, state: CliCardState) => void
  /** The provider selected right now (a ref in the component), compared with the one at the start of a run. */
  getProvider: () => ProviderId
  /** A live session was proven: make this CLI the active provider. */
  onConnected: (id: CliId) => void
}

export interface CliCardFlow {
  startSetup(id: CliId): void
  runInstall(id: CliId): Promise<void>
  connect(id: CliId): Promise<void>
  cancel(id: CliId): void
  /** The card is gone: later results are dropped (the IPC calls keep running in main regardless). */
  dispose(): void
  /** Undoes `dispose` when the same card mounts again; returns the cleanup for the mounting effect. */
  mount(): () => void
}

export function createCliCardFlow(deps: CliCardFlowDeps): CliCardFlow {
  let alive = true
  // One run token per card. Starting a flow, cancelling or disconnecting bumps it, so an older run (an install, a
  // connect, the five-minute login poll) stops acting: its writes, its terminal/login calls and its "connected"
  // report are all dropped once it is no longer the current run.
  const runs: Record<CliId, number> = { 'claude-cli': 0, 'codex-cli': 0 }
  const begin = (id: CliId): { live: () => boolean; set: (to: CliId, s: CliCardState) => void } => {
    const run = ++runs[id]
    const live = (): boolean => alive && runs[id] === run
    // Single choke point for all card-state writes of this run.
    return {
      live,
      set: (to, s) => {
        if (live()) deps.write(to, s)
      }
    }
  }

  // Step 1: show inline confirm prompt
  const startSetup = (id: CliId): void => {
    begin(id).set(id, { phase: 'confirming', msg: null, version: null })
  }

  // Step 2: user clicks Continue → install if missing, open login, honest chip.
  // The run number whose install step (detect, install, first connect test) is in flight, per card. A second
  // Continue during that step is ignored: an install already sent to main cannot be taken back.
  const installing: Record<CliId, number | null> = { 'claude-cli': null, 'codex-cli': null }
  const runInstall = async (id: CliId): Promise<void> => {
    if (installing[id] !== null && installing[id] === runs[id]) return
    const run = runs[id] + 1
    installing[id] = run
    try {
      await installSteps(id, () => {
        if (installing[id] === run) installing[id] = null
      })
    } finally {
      if (installing[id] === run) installing[id] = null
    }
  }
  const installSteps = async (id: CliId, leaveInstall: () => void): Promise<void> => {
    const { live, set } = begin(id)
    const api = deps.api()
    const startProvider = deps.getProvider()
    let binaryPresent = false
    let installAttempted = false
    let installOk: boolean | null = null
    let loginAttempted = false
    let testOk = false

    const markConnected = (version: string | null, msg: string | null): void => {
      if (!canShowConnected({ binaryPresent, testOk })) return
      if (live() && deps.getProvider() === startProvider) {
        deps.onConnected(id)
      }
      set(id, { phase: 'done', msg, version, binaryPresent, testOk: true })
    }

    set(id, { phase: 'installing', msg: 'Installing', version: null, binaryPresent: false, testOk: false })

    const detected = await api.cliDetect(id)
    if (!live()) return
    binaryPresent = !!detected.ok

    let decision = nextCliSetupStep({
      binaryPresent,
      testOk,
      installAttempted,
      installOk,
      loginAttempted
    })

    if (decision.action === 'install') {
      installAttempted = true
      const installResult = await api.cliInstall(id, (line) => {
        set(id, { phase: 'installing', msg: line || 'Installing', version: null, binaryPresent, testOk: false })
      })
      if (!live()) return
      if (installResult.needsTerminal) {
        api.cliSetup(id)
        loginAttempted = true
        set(id, {
          phase: 'waiting-for-login',
          msg: 'Waiting for login',
          version: null,
          binaryPresent,
          testOk: false
        })
        return
      }
      installOk = !!installResult.ok
      if (!installResult.ok) {
        set(id, {
          phase: 'install-error',
          msg: installResult.error || 'Installation failed.',
          version: null,
          binaryPresent: false,
          testOk: false
        })
        return
      }
      const again = await api.cliDetect(id)
      if (!live()) return
      binaryPresent = !!again.ok
      decision = nextCliSetupStep({
        binaryPresent,
        testOk,
        installAttempted,
        installOk,
        loginAttempted
      })
      if (decision.action === 'fail') {
        set(id, {
          phase: 'install-error',
          msg: installResult.error || 'Installation finished but the CLI binary is still missing.',
          version: null,
          binaryPresent: false,
          testOk: false
        })
        return
      }
    }

    if (!binaryPresent) {
      set(id, {
        phase: 'install-error',
        msg: 'CLI binary is not installed.',
        version: null,
        binaryPresent: false,
        testOk: false
      })
      return
    }

    set(id, { phase: 'connecting', msg: 'Connecting…', version: null, binaryPresent, testOk: false })
    const testResult = await api.cliTest(id)
    if (!live()) return
    testOk = !!testResult.ok && !!binaryPresent
    if (testOk) {
      markConnected(
        testResult.version ?? null,
        testResult.session === 'weekly-limit'
          ? testResult.error || 'Signed in. Weekly usage limit reached, not disconnected.'
          : 'Connected'
      )
      return
    }

    leaveInstall()
    loginAttempted = true
    api.cliLogin(id)
    set(id, {
      phase: 'waiting-for-login',
      msg: 'Waiting for login',
      version: null,
      binaryPresent,
      testOk: false
    })
    const deadline = Date.now() + 5 * 60 * 1000
    while (live() && Date.now() < deadline) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 2000)
      })
      if (!live()) return
      const again = await api.cliTest(id)
      if (!live()) return
      testOk = !!again.ok && binaryPresent
      if (canShowConnected({ binaryPresent, testOk })) {
        markConnected(
          again.version ?? null,
          again.session === 'weekly-limit'
            ? again.error || 'Signed in. Weekly usage limit reached, not disconnected.'
            : 'Connected'
        )
        return
      }
    }
    if (live()) {
      set(id, {
        phase: 'error',
        msg: 'Still waiting for login. Finish signing in, then press Connect.',
        version: null,
        binaryPresent,
        testOk: false
      })
    }
  }

  // Connect: install in-flow if the CLI is missing, then prove a live session. Never mark Connected
  // from this handler — main writes cliConnected only after connectCliSession returns ok.
  const connect = async (id: CliId): Promise<void> => {
    const { live, set } = begin(id)
    const api = deps.api()
    // Capture which provider was active when this connect attempt started — see the onConnected call below.
    const startProvider = deps.getProvider()
    set(id, { phase: 'connecting', msg: 'Connecting…', version: null })
    let r = await api.cliTest(id)
    if (!live()) return
    if (!r.ok && r.session === 'missing') {
      set(id, { phase: 'installing', msg: 'Installing…', version: null })
      const installResult = await api.cliInstall(id, (line) => {
        set(id, { phase: 'installing', msg: line, version: null })
      })
      if (!live()) return
      if (installResult.needsTerminal) {
        api.cliSetup(id)
        set(id, {
          phase: 'setup-opened',
          msg: 'Finish the login in the window that opened, then come back and press Connect.',
          version: null
        })
        return
      }
      if (!installResult.ok) {
        set(id, {
          phase: 'install-error',
          msg: installResult.error || 'Installation failed.',
          version: null
        })
        return
      }
      set(id, { phase: 'connecting', msg: 'Connecting…', version: null })
      r = await api.cliTest(id)
      if (!live()) return
    }
    const binaryPresent = r.ok || r.session !== 'missing'
    const testOk = !!r.ok && r.session !== 'missing'
    if (canShowConnected({ binaryPresent, testOk })) {
      // Same stale-resolution + provider-switch guard as runInstall above.
      // Weekly-limit is signed-in: Connect succeeds and we say so, instead of looking disconnected.
      if (deps.getProvider() === startProvider) {
        deps.onConnected(id)
      }
      set(id, {
        phase: 'done',
        msg:
          r.session === 'weekly-limit'
            ? r.error || 'Signed in. Weekly usage limit reached, not disconnected.'
            : 'Connected',
        version: r.version ?? null,
        binaryPresent: true,
        testOk: true
      })
    } else if (r.session === 'signed-out') {
      api.cliLogin(id)
      set(id, {
        phase: 'setup-opened',
        msg: 'Installed. Sign in through the window that opened, then come back and press Connect.',
        version: null
      })
    } else {
      set(id, {
        phase: 'error',
        msg: r.error || 'Could not connect. Finish signing in, then try again.',
        version: null,
        binaryPresent: r.session !== 'missing',
        testOk: false
      })
    }
  }

  // Cancel and Disconnect: the card goes idle and whatever run was in flight is retired.
  const cancel = (id: CliId): void => {
    begin(id).set(id, { phase: 'idle', msg: null, version: null })
  }

  const dispose = (): void => {
    alive = false
  }
  // StrictMode (dev) runs an effect's cleanup and then the effect again on the same instance, so mounting
  // revives the flow and hands back the cleanup that retires it.
  const mount = (): (() => void) => {
    alive = true
    return dispose
  }

  return { startSetup, runInstall, connect, cancel, dispose, mount }
}
