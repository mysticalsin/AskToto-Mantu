import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type Settings } from '@shared/ipc'

vi.mock('electron')

const state = vi.hoisted(() => ({
  settings: null as Settings | null,
  funded: [] as string[],
  transport: null as { url: string; secret: string } | null
}))
vi.mock('./store', () => ({
  getSettings: () => state.settings,
  getAllowedProviders: () => null
}))
vi.mock('./operator-ingest', () => ({
  operatorFundedProviders: () => state.funded,
  operatorAskTransport: () => state.transport
}))

import { visionCheckContextFromSettings } from './screen-check-context'

const TRANSPORT = { url: 'https://operator.example.test', secret: 'synthetic-secret' }
const settings = (partial: Partial<Settings> = {}): Settings => ({ ...DEFAULT_SETTINGS, ...partial })

describe('visionCheckContextFromSettings', () => {
  beforeEach(() => {
    state.settings = settings()
    state.funded = ['cloudflare']
    state.transport = TRANSPORT
  })

  it('is ready for the API check when the Operator funds a vision model', () => {
    expect(visionCheckContextFromSettings()).toMatchObject({ apiVisionReady: true, activeProvider: 'cloudflare' })
  })

  it('is not ready when the active provider is on-device, and keeps that provider so the API pass stays off', () => {
    state.settings = settings({ provider: 'local' })
    expect(visionCheckContextFromSettings()).toMatchObject({ apiVisionReady: false, activeProvider: 'local' })
  })

  it('is not ready when vision is set to run on-device', () => {
    const base = DEFAULT_SETTINGS.localLlm
    state.settings = settings({ provider: 'openai', localLlm: { ...base, useFor: { ...base.useFor, vision: true } } })
    expect(visionCheckContextFromSettings()).toMatchObject({ apiVisionReady: false, activeProvider: 'openai' })
  })
})
