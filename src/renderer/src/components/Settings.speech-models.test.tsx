import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type PublicSettings } from '@shared/ipc'
import { asrImportModelDescription, Settings, WhisperQualityRow } from './Settings'
import { asrAssetsRowStatus } from './OnboardingExperience'

// Browser permission effects are outside this render-only copy/control test. Layout scheduling is
// likewise irrelevant to server rendering; leave all production components and their markup real.
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>()
  return { ...react, useLayoutEffect: react.useEffect }
})

function renderSpeech(patch: Partial<PublicSettings> = {}): string {
  const settings = PublicSettingsSchema.parse({
    ...DEFAULT_SETTINGS,
    hasApiKey: false,
    providerReady: false,
    visionReady: false,
    hasKeys: {},
    hasEncryption: true,
    resolvedMeetingsFolder: '',
    ...patch
  })
  return renderToStaticMarkup(
    <Settings
      settings={settings}
      initialTab="audio"
      refreshSettings={async () => {}}
      patch={() => {}}
      saveKey={async () => {}}
      recoverEncryptedProfile={async () => ({ ok: false })}
      clearKey={async () => {}}
      testKey={async () => ({ ok: true })}
    />
  )
}

beforeEach(() => vi.stubGlobal('window', { navigator: { platform: 'MacIntel' } }))
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('MQA-311: Speech controls describe the model the runtime can actually use', () => {
  it.each(['best', 'fast'] as const)('does not offer a no-op packaged quality switch for %s', (asrQuality) => {
    vi.stubEnv('PROD', true)
    vi.stubEnv('DEV', false)
    const html = renderSpeech({ asrEngine: 'whisper', asrQuality })
    expect(html.includes('aria-label="Best transcription quality"')).toBe(false)
    expect(html.includes('aria-label="Prefer large live Whisper (development)"')).toBe(false)
    // Main loads the chosen or best installed Whisper (bestInstalledWhisperTier), not always Base.
    expect(html.includes('Live Whisper uses the Whisper model you chose, or else the best one on this computer')).toBe(
      true
    )
    expect(html.includes('Live Whisper uses the compact')).toBe(false)
  })

  // The engine follows the computer since 2026-12-22 (preferredFreshAsrEngine), so no one engine is "the default".
  it('states that the speech model follows the computer and can be changed', () => {
    const html = renderSpeech()
    expect(html.includes('Métis picks the speech model for this computer')).toBe(true)
    expect(html.includes('Parakeet is the default for live transcription')).toBe(false)
    expect(/more than 8 GB[^<]*Whisper/.test(html)).toBe(false)
  })

  it('does not tell a packaged user that an import-model download upgrades live transcription', () => {
    vi.stubEnv('PROD', true)
    vi.stubEnv('DEV', false)
    const html = renderSpeech({ asrEngine: 'whisper', asrWebgpuFallbackAt: 1_700_000_000_000 })
    expect(html.includes('The optional import model applies to imported recordings, not live transcription')).toBe(true)
    expect(html.includes('Download the high-accuracy model below')).toBe(false)
    expect(html.includes('Download the high-accuracy model to restore Best')).toBe(false)
  })

  it.each([
    true,
    false,
    null,
    undefined
  ])('never exposes development controls in production, even with probe %s', (bundled) => {
    vi.stubEnv('PROD', true)
    const html = renderToStaticMarkup(
      <WhisperQualityRow
        bundled={bundled}
        settings={{ asrEngine: 'whisper', asrQuality: 'best', managedKeys: [] }}
        patch={() => {}}
      />
    )
    expect(html.includes('role="switch"')).toBe(false)
  })

  it('retains the large-model preference only for unbundled development Whisper', () => {
    vi.stubEnv('PROD', false)
    const html = renderToStaticMarkup(
      <WhisperQualityRow
        bundled={false}
        settings={{ asrEngine: 'whisper', asrQuality: 'best', managedKeys: [] }}
        patch={() => {}}
      />
    )
    expect(html.includes('role="switch"')).toBe(true)
    expect(html.includes('aria-label="Prefer large live Whisper (development)"')).toBe(true)
    expect(html.includes('aria-checked="true"')).toBe(true)
  })

  it.each(['parakeet', 'apple'] as const)('does not offer the Whisper preference when %s is selected', (asrEngine) => {
    vi.stubEnv('PROD', false)
    const html = renderToStaticMarkup(
      <WhisperQualityRow
        bundled={false}
        settings={{ asrEngine, asrQuality: 'best', managedKeys: [] }}
        patch={() => {}}
      />
    )
    expect(html.includes('role="switch"')).toBe(false)
    expect(html.includes('Live Whisper uses')).toBe(false)
  })

  it('distinguishes an installed import model from the selected Parakeet engine', () => {
    const copy = asrImportModelDescription(
      { status: 'ready', ready: true, progress: 1, bytes: 1_610_000_000 },
      'parakeet'
    )
    expect(copy).toContain('import model installed (1.61 GB)')
    expect(copy).toContain('imports still use Parakeet')
    expect(copy).toContain('does not upgrade live transcription')
  })

  it.each([
    'whisper',
    'apple'
  ] as const)('offers the optional import model for %s without promising a live upgrade', (engine) => {
    const copy = asrImportModelDescription({ status: 'idle', ready: false, progress: 0, bytes: 1_610_000_000 }, engine)
    expect(copy).toContain('1.61 GB download')
    // Main takes an installed model before this one (whisper-import.ts), so Base is only the case with none.
    expect(copy).toContain('Whisper imports use a model from Speech on this computer first')
    expect(copy).toContain('with none, the compact base model until this one is downloaded')
    expect(copy).toContain('when 5 GB of memory is free')
    expect(copy).toContain('does not upgrade live transcription')
    expect(copy).not.toContain('model installed')
  })

  it.each([
    'whisper',
    'apple'
  ] as const)('says an installed import model comes after the models on this computer for %s', (engine) => {
    const copy = asrImportModelDescription({ status: 'ready', ready: true, progress: 1, bytes: 1_610_000_000 }, engine)
    expect(copy).toContain(
      'Whisper imports use a model from Speech on this computer first, this one only when there is none'
    )
    expect(copy).not.toContain('Available larger models are used')
  })

  // Main never verifies this model while one of these is selected (onDecodeAdmission in main's index.ts).
  it.each([
    'parakeet',
    'cohere'
  ] as const)('does not promise that imports use the import model while %s is selected', (engine) => {
    for (const ready of [true, false]) {
      const copy = asrImportModelDescription({ status: 'idle', ready, progress: 0, bytes: 1_610_000_000 }, engine)
      expect(copy).toContain('Imports use this model only while Whisper or Apple Speech is selected.')
      expect(copy).not.toContain('when 5 GB of memory is free')
    }
  })

  it('shows transfer progress without calling the larger import model installed', () => {
    const copy = asrImportModelDescription(
      { status: 'downloading', ready: false, progress: 0.42, bytes: 1_610_000_000 },
      'whisper'
    )
    expect(copy).toContain('imported recordings: 42% of 1.61 GB')
    expect(copy).not.toContain('installed')
  })

  it.each([
    'parakeet',
    'whisper',
    'apple'
  ] as const)('onboarding stays generic for the %s engine and does not name the speech model', (engine) => {
    const copy = asrAssetsRowStatus({ status: 'ready', ready: true, progress: 1, label: 'Ready' }, engine)
    expect(copy.state).toBe('ready')
    expect(copy.detail).toBe('Speech model files are ready on this device.')
    expect(copy.detail).not.toMatch(/parakeet|whisper|apple speech|asr\./i)
    expect(copy.detail).not.toContain('large')
  })
})
