import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type PublicSettings } from '@shared/ipc'
import { CompanyAiSection } from './CompanyAiSection'
import { AdminSettingsContext } from './settings-visibility'

function settings(patch: Partial<PublicSettings> = {}): PublicSettings {
  return PublicSettingsSchema.parse({
    ...DEFAULT_SETTINGS,
    hasApiKey: false,
    providerReady: false,
    visionReady: false,
    hasKeys: {},
    hasEncryption: true,
    resolvedMeetingsFolder: '',
    ...patch
  })
}

function render(admin: boolean, patch: Partial<PublicSettings> = {}): string {
  return renderToStaticMarkup(
    <AdminSettingsContext.Provider value={admin}>
      <CompanyAiSection
        settings={settings(patch)}
        patch={async (p) => settings(p)}
        locked={false}
        onConnect={() => undefined}
        connectError={null}
      />
    </AdminSettingsContext.Provider>
  )
}

describe('Settings focus: Cloudflare tokens are for IT (DESIGN.md D-3, SETFOCUS AC-9)', () => {
  it('a person sees one Company AI status, with no Cloudflare ids or browser log-in', () => {
    const html = render(false, { provider: 'cloudflare', hasKeys: { cloudflare: true } })
    expect(html).toContain('Company AI')
    expect(html).toContain('Connected. Métis uses the AI access your company provides.')
    expect(html).not.toContain('Cloudflare account id')
    expect(html).not.toContain('Gateway id')
    expect(html).not.toContain('Log in to Cloudflare')
  })

  it('offers Restore when the access that came with Métis was removed', () => {
    const html = render(false, { provider: 'cloudflare', hasKeys: {}, embeddedCloudflareKeyAvailable: true })
    expect(html).toContain('Not connected. The access that came with Métis was removed from this device.')
    expect(html).toContain('Restore company AI')
  })

  it('says what to do when there is no company access at all', () => {
    const html = render(false, { provider: 'cloudflare', hasKeys: {}, embeddedCloudflareKeyAvailable: false })
    expect(html).toContain('Not connected. Ask your IT team, or add your own AI key above.')
  })

  it('says it is not in use when another provider answers', () => {
    const html = render(false, { provider: 'anthropic', hasKeys: { anthropic: true } })
    expect(html).toContain('Not in use. Métis answers with the provider you chose above.')
  })

  it('administrators keep the gateway card and its ids, without "Nothing to paste" above two fields', () => {
    const html = render(true, { provider: 'cloudflare', hasKeys: { cloudflare: true } })
    expect(html).toContain('Cloudflare · AI Gateway')
    expect(html).toContain('aria-label="Cloudflare account id"')
    expect(html).toContain('aria-label="CF AI Gateway id"')
    expect(html).not.toContain('Nothing to paste')
    expect(html).toContain('Only Nova-3 cloud speech uses the account id and gateway id.')
  })
})
