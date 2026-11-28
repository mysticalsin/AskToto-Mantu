/**
 * Local AI no longer exists for users. These tests render the real Settings tabs (markup, not source) in the
 * states that used to expose the Local AI card, its routing option and the copy that sent people to enable it.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type PublicSettings } from '@shared/ipc'
import { Settings } from './Settings'

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>()
  return { ...react, useLayoutEffect: react.useEffect }
})

type Tab = 'ai' | 'audio' | 'intelligence'

function render(tab: Tab, patch: Record<string, unknown> = {}): string {
  const settings = PublicSettingsSchema.parse({
    ...DEFAULT_SETTINGS,
    hasApiKey: false,
    providerReady: false,
    visionReady: false,
    hasKeys: {},
    hasEncryption: true,
    resolvedMeetingsFolder: '',
    ...patch
  }) as PublicSettings
  return renderToStaticMarkup(
    <Settings
      settings={settings}
      initialTab={tab}
      refreshSettings={async () => {}}
      patch={() => {}}
      saveKey={async () => {}}
      recoverEncryptedProfile={async () => ({ ok: false })}
      clearKey={async () => {}}
      testKey={async () => ({ ok: true })}
      navigationGuard={{} as never}
    />
  )
}

const stub = (): unknown =>
  new Proxy(() => undefined, {
    get: (_t, k) => (k === 'then' ? undefined : stub()),
    apply: () => new Promise(() => {})
  })
beforeEach(() => vi.stubGlobal('window', { navigator: { platform: 'MacIntel' }, toto: stub() }))
afterEach(() => vi.unstubAllGlobals())

const LEGACY_LOCAL = {
  localLlm: {
    enabled: true,
    modelId: 'qwen3.5-0.8b',
    useFor: { suggest: true, summary: true, vision: true },
    fallback: true
  },
  routingMode: 'local'
}

describe('Settings > AI has no Local AI', () => {
  for (const [name, patch] of [
    ['a fresh profile', {}],
    ['a profile upgraded with Local AI on', LEGACY_LOCAL],
    ['a profile with a key and a ready provider', { hasKeys: { openai: true }, providerReady: true }]
  ] as const) {
    it(`renders no Local AI card, notice or on-device copy for ${name}`, () => {
      const html = render('ai', patch).replace(/&#x27;/g, "'")
      for (const text of [
        'Local AI',
        'Enable Métis Local',
        'Métis Local',
        'on-device model',
        'safety net',
        'Apple Intelligence',
        'sudo fm license',
        'Live suggestions',
        'Use as a fallback when cloud AI is unavailable',
        'Experience: more models',
        'Other providers',
        'NVIDIA',
        'OpenRouter',
        'checked as OpenAI'
      ]) {
        expect(html, text).not.toContain(text)
      }
      expect(html).toContain('API key')
      expect(html).toContain('type="password"')
    })

    it(`offers no Local routing option for ${name}`, () => {
      const html = render('ai', patch)
      expect(html).not.toContain('Routing mode')
      expect(html).not.toMatch(/<button[^>]*>Local<\/button>/)
    })
  }

  it('does not put an organisation chip on the only key field', () => {
    for (const allowedProviders of [['openai'], ['gemini'], []]) {
      const html = render('ai', { allowedProviders })
      const start = html.indexOf('aria-label="API key"')
      const end = html.indexOf('Your coding level')
      expect(start, String(allowedProviders)).toBeGreaterThanOrEqual(0)
      expect(end, String(allowedProviders)).toBeGreaterThan(start)
      expect(html.slice(start, end), String(allowedProviders)).not.toContain('Restricted by your organization')
    }
  })

  it('keeps speaker identification, which only lived inside the removed card', () => {
    const html = render('ai', {})
    expect(html).toContain('aria-label="Speaker identification (beta)"')
  })

  it('offers Save voiceprints, off, on a fresh install and says voiceprints from earlier versions are kept', () => {
    const html = render('ai', { speakerId: DEFAULT_SETTINGS.speakerId })
    expect(html).toContain('aria-checked="false" aria-label="Save voiceprints"')
    expect(html).toContain('Voiceprints saved by earlier versions are kept and still used.')
  })

  it('hides Save voiceprints while speaker identification is off', () => {
    expect(render('ai', { speakerId: { enabled: false, saveVoiceprints: true } })).not.toContain('Save voiceprints')
  })
})

describe('Settings tabs never send people to enable Local AI', () => {
  it('the Speech tab never tells people to enable Local AI', () => {
    for (const patch of [
      { backgroundScreenContext: true, backgroundScreenReady: false, localReady: false },
      { backgroundScreenContext: true, backgroundScreenReady: false, localReady: true }
    ]) {
      const html = render('audio', patch)
      expect(html).not.toContain('Enable Local AI')
      expect(html).not.toContain('Local AI is ready')
    }
  })

  it('the Intelligence tab has no on-device consolidation toggle', () => {
    const html = render('intelligence', {
      brainConsolidation: { enabled: true, maxPassesPerDay: 2, preferLocal: true }
    })
    expect(html).not.toContain('Prefer on-device model for consolidation')
  })
})
