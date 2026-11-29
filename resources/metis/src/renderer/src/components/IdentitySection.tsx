import { useEffect, useState } from 'react'
import { emptyLicenseStatus, type IdentitySnapshot } from '@shared/ipc'
import { IdentityCard } from './IdentityCard'
import { prefersReducedMotion } from '../lib/identity-card-motion'

const LOADING: IdentitySnapshot = {
  installId: '',
  installedAt: '',
  installedAtLabel: 'Installed',
  memberNumber: null,
  memberNumberLabel: 'pending',
  deviceName: 'This device',
  serialKind: 'install',
  serialDisplay: 'pending',
  license: emptyLicenseStatus()
}

/** The pass is identity only. The adjacent Operator card owns the single verified activation flow. */
export function IdentitySection({
  managedTier = null,
  managedAi
}: {
  managedTier?: 'metis' | 'metis-light' | null
  managedAi?: boolean
}): JSX.Element {
  const reduced = prefersReducedMotion()
  const [snap, setSnap] = useState<IdentitySnapshot>(LOADING)

  useEffect(() => {
    let mounted = true
    void window.toto.identitySnapshot().then((s) => {
      if (mounted) setSnap(s)
    }).catch(() => {
      // A device-name lookup failure must not block licence activation.
    })
    return () => { mounted = false }
  }, [])

  return (
    <div className="metis-identity">
      <IdentityCard
        snapshot={passSnapshot(snap)}
        managedTier={managedTier}
        managedAi={managedAi}
        reducedMotion={reduced}
      />
    </div>
  )
}

const UNASSIGNED_MEMBER_LINE = 'Your number appears when your licence is active.'

/** An unassigned number is a sentence, not the word pending in the hero slot. */
export function passSnapshot(snap: IdentitySnapshot): IdentitySnapshot {
  if (snap.memberNumber != null) return snap
  return { ...snap, memberNumberLabel: UNASSIGNED_MEMBER_LINE }
}
