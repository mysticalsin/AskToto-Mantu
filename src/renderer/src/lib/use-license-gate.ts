import { useCallback, useEffect, useState } from 'react'
import type { LicenseGateVerdict } from '@shared/ipc'

// License enforcement master switch lives in App as LICENSE_ENFORCEMENT. While it is off, every copy is
// treated as valid and the activation gate never renders. A managed-config licenseGateEnabled is inert
// while this switch is off. Flipping that constant alone ships a brick: Settings LICENSE_UI_ENABLED gates the
// only activation form, and main's 12h heartbeat is gated on licenseValid. Both switches move together.

export function useLicenseGate(
  licenseEnforced: boolean,
  refresh: () => Promise<unknown>
): { licenseGate: LicenseGateVerdict | null; recheckLicenseGate: () => Promise<void> } {
  // License gate verdict (main/license.ts checkLicenseGrace(), via the license:gate IPC channel). Only
  // fetched while enforcement is on. Re-fetches if that flips.
  const [licenseGate, setLicenseGate] = useState<LicenseGateVerdict | null>(null)
  useEffect(() => {
    if (!licenseEnforced) {
      setLicenseGate(null)
      return
    }
    let cancelled = false
    // FITO-185-X: bound license:gate — a hung invoke must not pin the post-boot Loading strip forever.
    // Fail-open (allowed:true) on timeout/reject so Reload/bar can paint; LicenseGate still shows when
    // a real verdict says !allowed.
    const failOpen: LicenseGateVerdict = { gateEnabled: true, allowed: true }
    const timer = window.setTimeout(() => {
      if (!cancelled) setLicenseGate(failOpen)
    }, 5000)
    void window.toto
      .licenseGate()
      .then(
        (verdict) => {
          if (!cancelled) setLicenseGate(verdict)
        },
        () => {
          if (!cancelled) setLicenseGate(failOpen)
        }
      )
      .finally(() => {
        window.clearTimeout(timer)
      })
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [licenseEnforced])
  // Re-fetches the verdict AND the underlying settings (a successful activation changes both
  // licenseServerUrl and the server-authoritative license fields) — used by LicenseGate's Activate and
  // Retry actions. The gate drops on its own, once `licenseGate.allowed` flips true, on the next render.
  const recheckLicenseGate = useCallback(async () => {
    const [verdict] = await Promise.all([window.toto.licenseGate(), refresh()])
    setLicenseGate(verdict)
  }, [refresh])
  return { licenseGate, recheckLicenseGate }
}
