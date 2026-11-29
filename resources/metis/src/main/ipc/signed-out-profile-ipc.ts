/**
 * Member-licence deactivation for the current profile.
 *
 * `requireAuth()` stays true on an unconfigured install, so a signed-out second profile could still
 * delete a licence cache that belongs to the profile it replaced. The delete runs only for the profile
 * that opened the process, or after this profile has its own session. A boundary that has already moved
 * is refused before `requireAuth()` runs again.
 */
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { IPC } from '@shared/ipc'
import type { MemberLicenseStatus } from '@shared/license-types'

export interface SignedOutProfileIpcDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  assertMainWindow(event: IpcMainInvokeEvent): void
  /** Live gate. Skipped when the boundary has already moved and this profile is signed out. */
  requireAuth(): boolean
  /** Signed-in bit for the profile `requireAuth()` just reloaded. */
  signedIn(): boolean
  /** Advances when the profile is reset or userData changes. Sign-out and quit do not advance it. */
  profileBoundary(): number
  deactivateMemberLicense(): MemberLicenseStatus
  memberLicenseStatus(): MemberLicenseStatus
}

export function registerSignedOutProfileIpc(deps: SignedOutProfileIpcDeps): void {
  const { ipcMain, assertMainWindow } = deps
  const openedBoundary = deps.profileBoundary()

  const machineSecretsAllowed = (): boolean => {
    const boundaryNow = deps.profileBoundary()
    if (boundaryNow !== openedBoundary && !deps.signedIn()) return false
    const authed = deps.requireAuth()
    if (deps.signedIn()) return true
    if (!authed) return false
    return deps.profileBoundary() === openedBoundary
  }

  ipcMain.handle(IPC.memberLicenseDeactivate, (event) => {
    assertMainWindow(event)
    if (!machineSecretsAllowed()) return deps.memberLicenseStatus()
    return deps.deactivateMemberLicense()
  })
}
