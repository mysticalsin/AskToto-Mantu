import type { SpeechPackComponentSnapshot } from '@shared/speech-pack'

type PackState = SpeechPackComponentSnapshot['state']
type Readiness =
  | 'ready'
  | 'model-needed'
  | 'runtime-needed'
  | 'not-configured'
  | 'incompatible'
  | 'repair-needed'
  | 'unavailable'

const TRANSFER: ReadonlySet<PackState> = new Set([
  'queued',
  'downloading',
  'verifying',
  'self-testing',
  'paused',
  'error'
])

export function packStateLabel(state: PackState): string {
  switch (state) {
    case 'not-installed':
      return 'Not downloaded'
    case 'repair-needed':
      return 'Needs repair'
    case 'not-configured':
      return 'Download unavailable'
    case 'queued':
      return 'Starting'
    case 'downloading':
      return 'Downloading'
    case 'verifying':
      return 'Checking files'
    case 'self-testing':
      return 'Testing on this device'
    case 'ready':
      return 'Ready'
    case 'paused':
      return 'Paused'
    case 'error':
      return 'Could not finish'
  }
}

export function readinessLabel(state: Readiness): string {
  switch (state) {
    case 'ready':
      return 'Ready'
    case 'model-needed':
      return 'Model needed'
    case 'runtime-needed':
      return 'Runtime needed'
    case 'not-configured':
      return 'Runtime not configured'
    case 'incompatible':
      return 'Not compatible with this device'
    case 'repair-needed':
      return 'Needs repair'
    case 'unavailable':
      return 'Unavailable'
  }
}

/** A paused or failed transfer is the status. Readiness explains a model that is sitting idle. */
export function displayedPackState(componentState: PackState, readiness: Readiness | undefined): string {
  if (!readiness) return 'Engine status unavailable'
  if (TRANSFER.has(componentState)) return packStateLabel(componentState)
  if (readiness !== 'ready') return readinessLabel(readiness)
  // The engine has its model from somewhere else (it came with the install), so nothing is missing.
  if (componentState === 'not-installed') return 'Ready'
  return packStateLabel(componentState)
}

function gib(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`
}

/** How long Settings waits for the first speech-pack snapshot before it stops saying it is loading. */
export const SPEECH_PACK_STATUS_TIMEOUT_MS = 5_000

export const SPEECH_PACK_STATUS_UNAVAILABLE = 'Speech-pack status is unavailable right now.'

/** Disk figures already measured for this row. A missing figure is left unsaid. */
export function packDiskLine(
  row: Pick<SpeechPackComponentSnapshot, 'state' | 'requiredBytes' | 'freeBytes'>
): string | null {
  if (row.state !== 'error' || row.requiredBytes === undefined) return null
  const need = `Needs ${gib(row.requiredBytes)} of free space.`
  if (row.freeBytes === undefined) return need
  return `${need} ${gib(row.freeBytes)} is free.`
}

export function downloadsTurnedOffNote(
  featureEnabled: boolean,
  canReview: boolean,
  active: boolean,
  engineReady = false
): string | null {
  if (featureEnabled || !canReview || active || engineReady) return null
  return 'Downloads are turned off.'
}
