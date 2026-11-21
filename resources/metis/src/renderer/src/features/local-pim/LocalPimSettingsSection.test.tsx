import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { LOCAL_PIM_SETTINGS_COPY } from '@shared/local-pim'
import { LocalPimSettingsSection } from './LocalPimSettingsSection'

describe('LocalPimSettingsSection', () => {
  it('renders the consent toggle off, with the privacy description', () => {
    const markup = renderToStaticMarkup(
      <LocalPimSettingsSection enabled={false} managed={false} onChange={() => undefined} />
    )
    expect(markup).toContain(LOCAL_PIM_SETTINGS_COPY.label)
    expect(markup).toContain('Off until you turn it on')
    expect(markup).toContain('does not sign in to Microsoft')
    expect(markup).toContain('aria-checked="false"')
    expect(markup).toContain('role="switch"')
  })

  it('can show the toggle on, and a managed profile cannot flip it', () => {
    const on = renderToStaticMarkup(<LocalPimSettingsSection enabled managed={false} onChange={() => undefined} />)
    expect(on).toContain('aria-checked="true"')
    const managed = renderToStaticMarkup(
      <LocalPimSettingsSection enabled={false} managed onChange={() => undefined} />
    )
    expect(managed).toContain('disabled')
  })
})
