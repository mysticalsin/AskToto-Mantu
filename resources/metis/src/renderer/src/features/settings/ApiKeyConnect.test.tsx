import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PROVIDERS } from '@shared/providers'
import { REMOVED_PROVIDER_NOTICE } from '@shared/provider-key-detect'
import { ApiKeyConnectView } from './ApiKeyConnect'

describe('API key field', () => {
  it('shows one key field, the detected provider, and a model picker', () => {
    const html = renderToStaticMarkup(
      <ApiKeyConnectView
        notice={REMOVED_PROVIDER_NOTICE}
        status={`Connected to ${PROVIDERS.openai.label}`}
        models={PROVIDERS.openai.models}
        model={PROVIDERS.openai.defaultModel}
        showModel
        customBaseUrl="https://example.test/v1"
      />
    )
    expect(html.match(/type="password"/g)).toHaveLength(1)
    expect(html).toContain('API key')
    expect(html).toContain(`Connected to ${PROVIDERS.openai.label}`)
    expect(html).toContain('role="status"')
    expect(html).toContain(PROVIDERS.openai.defaultModel)
    expect(html).toContain('Advanced')
    expect(html).toContain(REMOVED_PROVIDER_NOTICE)
    expect(html).not.toContain('NVIDIA')
    expect(html).not.toContain('OpenRouter')
    expect(html).not.toContain('Experience: more models')
  })

  it('keeps an error as text, including when motion is reduced', () => {
    const html = renderToStaticMarkup(
      <ApiKeyConnectView
        notice={null}
        status="This key is not from a supported provider."
        models={[]}
        model=""
        showModel={false}
        customBaseUrl=""
      />
    )
    expect(html).toContain('This key is not from a supported provider.')
    expect(html).toContain('aria-live="polite"')
    expect(html).not.toMatch(/animate-|@keyframes/)
  })
})
