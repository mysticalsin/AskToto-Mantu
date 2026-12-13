import { describe, expect, it } from 'vitest'
import { COHERE_DEVICE_TIERS, type CohereDeviceState } from '@shared/cohere-device-tier'
import { cohereDeviceProgressLine, cohereDeviceSpecsLine } from './CohereDeviceModelCard'

const BASE_STATE: CohereDeviceState = {
  status: 'idle',
  eligible: true,
  recommended: true,
  ready: false,
  available: true,
  recommendedTierId: 'cohere-transcribe-2-nano',
  installedTierId: null,
  activeTierId: null,
  label: 'Cohere Transcribe 2 Nano',
  bytesTotal: COHERE_DEVICE_TIERS['cohere-transcribe-2-nano'].totalBytes,
  bytesDone: 0,
  progress: 0,
  ramGB: 36,
  cpuCores: 14,
  threads: 4,
  userRemoved: false,
  reason: 'High-spec device'
}

describe('CohereDeviceModelCard helpers', () => {
  it('formats device specs and thread budget clearly', () => {
    const line = cohereDeviceSpecsLine(BASE_STATE)
    expect(line).toContain('36 GB RAM')
    expect(line).toContain('14 cores')
    expect(line).toContain('Cohere Transcribe 2 Nano')
    expect(line).toContain('4 threads')
  })

  it('formats download progress with percentage and MB counts', () => {
    const line = cohereDeviceProgressLine({
      ...BASE_STATE,
      status: 'downloading',
      bytesDone: Math.round(BASE_STATE.bytesTotal / 2),
      progress: 0.5
    })
    expect(line).toContain('50%')
    expect(line).toContain('259 / 518 MB')
  })
})
