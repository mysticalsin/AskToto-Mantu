/**
 * What an installed app refuses to start with. The Electron fuses already ignore NODE_OPTIONS, --inspect and
 * the run-as-node variable; no fuse covers the Chromium switches below, each of which lets another program on the
 * machine read the app, run code inside it or turn a protection off. Kept open for development and QA-identity
 * builds, a test copy whose inspector fuse was switched on (that copy is already under the harness's control),
 * and a machine whose administrator writes `"allowDebugSwitches": true` in the machine-wide managed-config,
 * which is how the packaged measuring job attaches.
 */
import { url as inspectorUrl } from 'node:inspector'
import { adminFlag } from './auth-enforcement'
import { QA_IDENTITY_BUILD } from './qa-identity'
import { askAboutMachinePolicyEarly } from './win-security'

/** Asked with the first lines of the app. index.ts makes nothing that reads a setting before it is answered. */
export const machinePolicyAsked = askAboutMachinePolicyEarly()

const REFUSED_SWITCHES = [
  'remote-debugging-port',
  'remote-debugging-pipe',
  'remote-debugging-address',
  'remote-allow-origins',
  'inspect',
  'inspect-brk',
  'inspect-port',
  'inspect-publish-uid',
  'js-flags',
  'renderer-cmd-prefix',
  'utility-cmd-prefix',
  'gpu-launcher',
  'browser-subprocess-path',
  'no-sandbox',
  'disable-web-security',
  'ignore-certificate-errors',
  'ssl-key-log-file',
  'log-net-log',
  'load-extension',
  'host-resolver-rules',
  'host-rules'
]
/** Variables that write TLS keys to disk or stop certificates being checked. */
const DROPPED_ENV = ['SSLKEYLOGFILE', 'NODE_TLS_REJECT_UNAUTHORIZED']

interface LaunchHost {
  isPackaged: boolean
  commandLine: { hasSwitch(name: string): boolean }
  exit(code: number): void
}

/** Call before the app is ready, and before the app adds switches of its own. */
export function guardLaunch(
  host: LaunchHost,
  env: Record<string, string | undefined> = process.env,
  liveInspector: string | undefined = inspectorUrl(),
  adminAllows: () => boolean = () => adminFlag('allowDebugSwitches')
): void {
  if (!host.isPackaged || QA_IDENTITY_BUILD || liveInspector) return
  const refused = REFUSED_SWITCHES.find((name) => host.commandLine.hasSwitch(name))
  if (refused && !adminAllows()) {
    // The switch name only: its value can be a path or an address.
    process.stderr.write(`Metis does not start with --${refused}.\n`)
    host.exit(1)
    return
  }
  for (const name of DROPPED_ENV) delete env[name]
}
