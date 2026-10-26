/**
 * Production composition of computer control (G38). One helper host and one port per process, created with the
 * confirmation runtime (command-confirm-runtime.ts) and released with it: Stop, sign-out, lock and quit end the helper,
 * so no element token and no Accessibility child outlives the step that asked for it. The helper is started lazily by
 * the first request, so nothing runs until the action-selection loop (G42) uses the port. G39's supervisor sits between the two: callers
 * only ever see the supervised port.
 *
 * Electron, the mac helper binary and the audit log are touched only here.
 */
import { join } from 'node:path'
import { app } from 'electron'
import { auditLog } from '../logger'
import { macHelperPath, macHelperPresent } from '../mac-helper'
import { currentPartitionId } from '../memory-partition/memory-access'
import { createJsonLineHelperHost } from '../infra/process/json-line-helper-host'
import { runActionLoop, type ActionLoopRequest, type ActionLoopResult } from './action-loop'
import { createComputerControl, type ComputerReleaseReason } from './computer-control'
import { superviseComputerControl, type SupervisedComputerControl } from './helper-supervisor'
import { createFileReceiptIo } from './receipt-file-io'
import { createComputerReceiptLog } from './receipt-log'
import { computerPlanApprovals } from './plan-approvals'
import { confirmComputerPlan, type ComputerPlanConfirmRequest } from './plan-confirm'

export interface ComputerControlRuntimeOptions {
  /** True while Métis records a meeting: computer control refuses and the helper stays out of the capture path. */
  isRecordingMeeting(): boolean
  platform?: NodeJS.Platform
}

export function createComputerControlRuntime(options: ComputerControlRuntimeOptions): SupervisedComputerControl {
  const platform = options.platform ?? process.platform
  const host = createJsonLineHelperHost({
    spec: () =>
      platform === 'darwin' && macHelperPresent() ? { command: macHelperPath(), args: ['ax-control'] } : null
  })
  const inner = createComputerControl({
    platform,
    host,
    isRecordingMeeting: options.isRecordingMeeting,
    audit: (event, metadata) => auditLog(event, metadata)
  })
  // G39: bounded restarts, a durable content-free receipt before every act, reconcile before any replay.
  return superviseComputerControl({
    inner,
    receipts: createComputerReceiptLog({
      io: createFileReceiptIo(join(app.getPath('userData'), 'computer-control-receipts')),
      scope: currentPartitionId,
      now: Date.now
    }),
    now: Date.now,
    audit: (event, metadata) => auditLog(event, metadata)
  })
}

let shared: SupervisedComputerControl | null = null

/** Installed by createCommandConfirmRuntime; cleared when it is disposed. */
export function setComputerControl(port: SupervisedComputerControl | null): void {
  shared?.release('quit')
  shared = port
}

/** The one port the action-selection loop (G42) and the helper supervisor (G39) use. Null until the runtime exists. */
export function computerControl(): SupervisedComputerControl | null {
  return shared
}

/** Stop, sign-out, lock and quit: end the helper and drop every token. Safe before the runtime exists. */
export function releaseComputerControl(reason: ComputerReleaseReason): void {
  shared?.release(reason)
  // A plan confirmed before Stop, sign-out, lock or quit can no longer run.
  computerPlanApprovals().clear()
}

/**
 * G42: runs a confirmed plan through the bounded action-selection loop on the one supervised port. The step lease (G06)
 * and the Escape hold (G40) of the calling task arrive as `lease`; the meeting guard is the port's own (it refuses every
 * snapshot and act while a meeting records, and the loop stops on that refusal). Without a runtime nothing is attempted.
 */
export function runComputerPlan(request: ActionLoopRequest): Promise<ActionLoopResult> {
  const port = shared
  if (!port) {
    return Promise.resolve({
      status: 'stopped',
      reason: 'port_refused',
      detail: 'helper_unavailable',
      stepIndex: 0,
      idempotencyKey: null,
      actInFlight: false,
      steps: []
    })
  }
  return runActionLoop(
    {
      port,
      // G97 (S-01): only a plan the owner confirmed on the card (plan-confirm.ts) can run, once.
      approvals: computerPlanApprovals(),
      now: Date.now,
      audit: (event, metadata) => auditLog(event, metadata)
    },
    request
  )
}

/**
 * G97 (S-01): the one entry CAP-24 wires. The owner confirms the exact plan on the connector confirm card (dedicated
 * window, user gesture); only then is the plan run, once, with the proposal id the card minted. A plan nobody
 * confirmed never reaches the port.
 */
export async function confirmAndRunComputerPlan(
  request: ComputerPlanConfirmRequest,
  lease?: ActionLoopRequest['lease']
): Promise<ActionLoopResult> {
  // Loaded on use: the connector runtime (with its auth and Graph imports) is not part of starting computer control.
  const { connectorCatalog, connectorConfirmBroker } = await import('../features/connectors/connector-runtime')
  const confirmed = await confirmComputerPlan(
    { broker: connectorConfirmBroker(), catalogRevision: () => connectorCatalog.current().revision },
    request
  )
  if (!confirmed.ok) {
    return {
      status: 'stopped',
      reason: 'not_confirmed',
      detail: null,
      stepIndex: 0,
      idempotencyKey: null,
      actInFlight: false,
      steps: []
    }
  }
  return runComputerPlan({
    grant: request.grant,
    steps: request.steps.map((step) => ({ ...step, proposalId: confirmed.proposalId })),
    ...(lease ? { lease } : {})
  })
}
