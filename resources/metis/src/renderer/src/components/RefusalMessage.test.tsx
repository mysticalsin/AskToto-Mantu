import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE } from '@shared/intelligence-pass'
import { RefusalMessage } from './IntelligenceUpdateButton'

describe('the on-device refusal on the Intelligence surfaces', () => {
  it('links to the Settings section that holds the way out', () => {
    const html = renderToStaticMarkup(
      <RefusalMessage message={LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE} onOpenSettings={() => {}} />
    )

    expect(html).toContain('On-device processing is no longer available')
    expect(html).toMatch(/<button[^>]*>Open Settings<\/button>/)
  })

  it('adds no link to any other error, or when Settings cannot be opened from here', () => {
    expect(renderToStaticMarkup(<RefusalMessage message="Sign in first." onOpenSettings={() => {}} />)).not.toContain(
      '<button'
    )
    expect(renderToStaticMarkup(<RefusalMessage message={LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE} />)).not.toContain(
      '<button'
    )
  })
})
