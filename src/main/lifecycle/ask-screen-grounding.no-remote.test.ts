import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyPostOcrScreenEnrichment, type AskScreenPostOcrDeps } from './ask-screen-grounding'

vi.mock('electron')

const ACCOUNT_URL = 'https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/v1'

/** Everything a profile that once had Cloudflare AI could hand the grounding step: a saved token and a URL. */
function deps(screenContext: string | undefined): AskScreenPostOcrDeps {
  return {
    req: { id: 'a', mode: 'answer', prompt: 'What does Acme owe us?', screenContext, wantsScreenContext: true },
    settings: { cloudflareBaseUrl: ACCOUNT_URL, contentProtection: true, provider: 'openai', providerModels: {} },
    wasVisionAsk: false,
    rawAskImage: 'aGVsbG8=',
    preScreenExcluded: false,
    noScreenTextMessage: 'none',
    screenPreprocess: { foreground: () => null, latest: () => null },
    privateViewOn: () => false,
    liveScreenIntel: () => ({ clear() {}, observe() {}, deltas: { recentDeltas: () => [] } }),
    ocrCapture: { forget() {}, escalateVisual: () => ({ escalate: false }) },
    getEmbeddedCloudflareCredential: () => null,
    getApiKey: () => 'acme-token-000000000000000000',
    logInfo() {}
  } as unknown as AskScreenPostOcrDeps
}

describe('screen reading stays on the device', () => {
  afterEach(() => vi.unstubAllGlobals())

  it.each([
    ['with screen text', 'Invoice 42\nAcme Corp\nTotal 1200'],
    ['with a picture and no text', undefined]
  ])('makes no network call before the answer, %s', async (_name, screenContext) => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('no network')))
    vi.stubGlobal('fetch', fetchSpy)
    await applyPostOcrScreenEnrichment(deps(screenContext))
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
