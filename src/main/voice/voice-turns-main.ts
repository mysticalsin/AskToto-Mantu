/**
 * The production composition of the voice turn pipeline (V03): the router, the executor and the durable task
 * bridge, bound to main's live state.
 *
 * index.ts hands this module its command confirmation (policy and lifecycle live there), the input authority
 * (meeting reservation) and the main window, and gets back the `turns` handler the voice runtime calls. The
 * dispatch is the same task bridge CommandConfirmation uses (one archive, one set of uncertain tasks), so an
 * immediate run and a confirmed run share the same durability and the same never-replay guarantee.
 *
 * The classifier seam is deliberately unbound: no provider, model or endpoint is resolved here. Text the grammar
 * does not recognise goes to the typed Ask path, under the Ask disclosure, until the owner confirms the model
 * allowlist for intent classification (D-14).
 */
import type { CommandControlProposal, CommandExecutor } from '../command-control'
import type { CommandConfirmation } from '../command-confirmation'
import type { InputSessionAuthority } from '../input-session-authority'
import { auditLog } from '../logger'
import { desktopActionTaskDeps } from '../tasks/desktop-action-task-runtime'
import { VOICE_ACTIONS_IPC } from '@shared/voice/voice-turn'
import type { VoiceActionsRuntimeDeps } from './voice-actions-runtime'
import { randomUUID } from 'node:crypto'
import type { ClarifyDropReason } from './clarify-protocol'
import { createVoiceTurnPipeline, type VoiceTurnOutcome } from './voice-turn-handler'

interface WindowLike {
  isDestroyed(): boolean
  webContents: { id?: number; send(channel: string, payload: unknown): void }
}

export interface MainVoiceTurnsDeps {
  commandControl: Pick<CommandConfirmation, 'immediateRunGate' | 'proposeChecked'> &
    Partial<Pick<CommandConfirmation, 'grantDecision' | 'useGrant'>>
  authority: Pick<InputSessionAuthority, 'hasMeetingReservation'>
  window(): WindowLike | null | undefined
  platform?: NodeJS.Platform
  /** Defaults to the shared durable task bridge. */
  execute?: CommandExecutor
  /** V04 and V05 render the outcome (card, pill). Nothing in main depends on it. */
  onOutcome?(outcome: VoiceTurnOutcome, turnId: string): void
}

export function createMainVoiceTurns(deps: MainVoiceTurnsDeps): NonNullable<VoiceActionsRuntimeDeps['turns']> {
  let revision = 0
  const live = (): ReturnType<MainVoiceTurnsDeps['commandControl']['immediateRunGate']> | null => {
    try {
      return deps.commandControl.immediateRunGate()
    } catch {
      return null // a broken gate is a denial
    }
  }
  // G35 lineage: one clarification belongs to one owner window, one voice session and one task. Dropping the
  // pending question rotates both ids, so nothing minted before a Stop or sign-out can answer after it.
  let lineage = { sessionId: randomUUID(), taskId: randomUUID() }
  const pipeline = createVoiceTurnPipeline({
    clarify: {
      binding() {
        const id = live()?.ownerWebContentsId
        return typeof id === 'number' ? { ownerId: `wc:${id}`, ...lineage } : null
      }
    },
    // No classifier is bound in 2.12 (see the header), so the provider-readiness answer never matters.
    router: { providerReady: () => false },
    executor: {
      platform: deps.platform ?? process.platform,
      execute: deps.execute ?? ((request, context) => desktopActionTaskDeps().execute(request, context)),
      async propose(request): Promise<CommandControlProposal | null> {
        const id = live()?.ownerWebContentsId
        // Through the preflight: a spoken create gets the same card, Return guard, TTL and focus restore.
        return typeof id === 'number'
          ? deps.commandControl.proposeChecked({ webContentsId: id, revision: ++revision }, request)
          : null
      },
      owner() {
        const id = live()?.ownerWebContentsId
        return typeof id === 'number' ? { webContentsId: id, revision } : null
      },
      grants: {
        async decide(request, source) {
          const id = live()?.ownerWebContentsId
          if (typeof id !== 'number' || !deps.commandControl.grantDecision) throw new Error('no_grants')
          return deps.commandControl.grantDecision(id, request, source)
        },
        use: (grantId) => deps.commandControl.useGrant?.(grantId) ?? false
      },
      gate() {
        const gate = live()
        return {
          authenticated: gate?.authenticated === true,
          listenEntitled: gate?.listenEntitled === true,
          ownerPresent: gate?.ownerPresent === true,
          ownerVisible: gate?.ownerVisible === true,
          onboardingExclusive: gate?.onboardingExclusive !== false,
          lifecycleHooksReady: gate?.lifecycleHooksReady === true,
          meetingReserved: deps.authority.hasMeetingReservation
        }
      }
    },
    sendAsk(ask) {
      const win = deps.window()
      if (win && !win.isDestroyed()) win.webContents.send(VOICE_ACTIONS_IPC.ask, ask)
    },
    onOutcome: deps.onOutcome,
    audit: (event, data) => auditLog(event, data)
  })
  return {
    handle: (text, claim) => pipeline.handle(text, claim),
    dropClarification(reason: ClarifyDropReason) {
      pipeline.dropClarification(reason)
      lineage = { sessionId: randomUUID(), taskId: randomUUID() }
    }
  }
}

interface RevealableWindow {
  isDestroyed(): boolean
  isVisible(): boolean
  showInactive(): void
}

/**
 * Reveal the Métis window for a question or action spoken while it was hidden. The reveal controller restores a parked
 * overlay; `showInactive` then makes sure a window that is still hidden is shown without activating it, so the app the
 * person is using keeps the keyboard. Never `show()` (see no-show-steals-focus.contract.test.ts).
 */
export function createOwnerReveal(deps: {
  ensureWindow(): RevealableWindow | null
  reveal(reason: 'hotkey'): void
}): () => void {
  return () => {
    const w = deps.ensureWindow()
    if (!w) return
    deps.reveal('hotkey')
    if (!w.isDestroyed() && !w.isVisible()) w.showInactive()
  }
}
