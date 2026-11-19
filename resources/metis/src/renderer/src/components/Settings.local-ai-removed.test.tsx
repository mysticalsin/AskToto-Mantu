/**
 * Local AI no longer exists for users: the copy and gates outside Settings that used to offer a local answer
 * or tell people to enable Métis Local.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  INTELLIGENCE_PASS_BOTH_FAILED,
  INTELLIGENCE_PASS_NO_PROVIDER,
  LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE
} from '@shared/intelligence-pass'
import { NO_PROVIDER_INDEX_COPY } from '../lib/intelligence-update'
import { QuickActions } from './QuickActions'

describe('copy that used to send people to enable Local AI', () => {
  it('the Update Intelligence messages never name Local AI or Métis Local', () => {
    for (const text of [NO_PROVIDER_INDEX_COPY, INTELLIGENCE_PASS_NO_PROVIDER, INTELLIGENCE_PASS_BOTH_FAILED]) {
      expect(text).not.toMatch(/local ai|métis local|on-device/i)
    }
  })

  it('the refusal for a stored on-device choice says it is gone and points to Company AI', () => {
    expect(LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE).not.toMatch(/local ai|métis local/i)
    expect(LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE).toContain('no longer available')
    expect(LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE).toContain('Company AI')
  })

  it('quick actions never offer or name a local answer when no provider is ready', () => {
    const html = renderToStaticMarkup(<QuickActions onAction={() => {}} rainbowRing={false} providerReady={false} />)
    expect(html).not.toContain('Métis Local')
    expect(html.match(/title="Connect an AI provider first"/g)).toHaveLength(4)
  })

  it('quick actions are live once a provider is ready', () => {
    const html = renderToStaticMarkup(<QuickActions onAction={() => {}} rainbowRing={false} providerReady />)
    expect(html).not.toContain('disabled=""')
  })
})
