import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  contract: { status: 'verified', profile: 'lean' } as { status: string; profile?: string },
  ready: vi.fn(async () => true)
}))
vi.mock('./features/components/speech-pack/package-runtime-state', () => ({
  getPackageRuntimeContract: async () => mocks.contract
}))
vi.mock('./asr-model-download', () => ({
  asrModelDownloadState: () => ({ status: 'idle', progress: 0 }),
  isHighTierAsrModelReady: mocks.ready
}))
vi.mock('./asr-model-manifest', () => ({ asrModelBytes: () => 1_610_000_000 }))

const { asrImportModelState } = await import('./asr-import-model-state')

describe('the optional import-only Whisper model (1.61 GB) as the renderer sees it', () => {
  beforeEach(() => mocks.ready.mockClear())

  it('is not offered on a lean install, which cannot run it, and the 1.61 GB files are never hashed there', async () => {
    mocks.contract = { status: 'verified', profile: 'lean' }
    await expect(asrImportModelState()).resolves.toMatchObject({ available: false, ready: false })
    expect(mocks.ready).not.toHaveBeenCalled()
  })

  it.each(['full', 'development'])('is offered on a %s package', async (profile) => {
    mocks.contract = { status: 'verified', profile }
    await expect(asrImportModelState()).resolves.toMatchObject({ available: true, ready: true, bytes: 1_610_000_000 })
  })

  it('is not offered when the package profile is invalid', async () => {
    mocks.contract = { status: 'invalid' }
    await expect(asrImportModelState()).resolves.toMatchObject({ available: false })
  })
})
