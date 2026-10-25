/**
 * Production composition of computer control (G38). One helper host and one port per process, created with the
 * confirmation runtime (command-confirm-runtime.ts) and released with it: Stop, sign-out, lock and quit end the helper,
 * so no element token and no Accessibility child outlives the step that asked for it. The helper is started lazily by
 * the first request, so nothing runs until the action-selection loop (G42) or the supervisor (G39) uses the port.
 *
 * Electron, the mac helper binary and the audit log are touched only here.
 */
import { auditLog } from '../logger'
import { macHelperPath, macHelperPresent } from '../mac-helper'
import { createJsonLineHelperHost } from '../infra/process/json-line-helper-host'
import { createComputerControl, type ComputerControlPort, type ComputerReleaseReason } from './computer-control'

export interface ComputerControlRuntimeOptions {
  /** True while Métis records a meeting: computer control refuses and the helper stays out of the capture path. */
  isRecordingMeeting(): boolean
  platform?: NodeJS.Platform
}

export function createComputerControlRuntime(options: ComputerControlRuntimeOptions): ComputerControlPort {
  const platform = options.platform ?? process.platform
  const host = createJsonLineHelperHost({
    spec: () =>
      platform === 'darwin' && macHelperPresent() ? { command: macHelperPath(), args: ['ax-control'] } : null
  })
  return createComputerControl({
    platform,
    host,
    isRecordingMeeting: options.isRecordingMeeting,
    audit: (event, metadata) => auditLog(event, metadata)
  })
}

let shared: ComputerControlPort | null = null

/** Installed by createCommandConfirmRuntime; cleared when it is disposed. */
export function setComputerControl(port: ComputerControlPort | null): void {
  shared?.release('quit')
  shared = port
}

/** The one port the action-selection loop (G42) and the helper supervisor (G39) use. Null until the runtime exists. */
export function computerControl(): ComputerControlPort | null {
  return shared
}

/** Stop, sign-out, lock and quit: end the helper and drop every token. Safe before the runtime exists. */
export function releaseComputerControl(reason: ComputerReleaseReason): void {
  shared?.release(reason)
}
