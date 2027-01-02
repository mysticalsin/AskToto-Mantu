import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { readModuleSource } from '../../../../test-helpers/module-source'
import { MonidPrepSection, monidKeyLine } from './MonidPrepSection'

function sampleSettings(over: Partial<PublicSettings> = {}): PublicSettings {
  return {
    monidPrepEnabled: false,
    monidAutoSecondBrain: false,
    monidVaultSyncFolder: '',
    managedKeys: [],
    ...over
  } as unknown as PublicSettings
}

describe('MonidPrepSection', () => {
  it('renders setup controls, toggles, vault folder input, and live lookup test with zero em dashes', () => {
    const html = renderToStaticMarkup(<MonidPrepSection settings={sampleSettings()} patch={vi.fn()} />)
    expect(html).toContain('Meeting Prep 360 (Monid.ai)')
    expect(html).toContain('Monid API key not set')
    expect(html).toContain('Enrich external pre-meeting recaps automatically')
    expect(html).toContain('Feed Second Brain automatically after enrichment')
    expect(html).toContain('Obsidian Second Brain vault folder (optional)')
    expect(html).toContain('Test 360 attendee and company lookup')
    expect(html).not.toMatch(/role="switch"[^>]*aria-checked="true"/)
    expect(html).not.toContain('\u2014')
  })

  it('uses design tokens only (zero raw hex literals) and zero em dashes in source', () => {
    const source = readModuleSource(__dirname, './MonidPrepSection').text
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(source).not.toContain('\u2014')
  })

  it('says what is known of the stored key: connected, rejected, or saved and not checked', () => {
    expect(monidKeyLine(null)).toBe('Monid API key not set')
    expect(monidKeyLine({ configured: true })).toBe('Monid connected')
    expect(monidKeyLine({ configured: true, error: 'Monid API key was rejected.' })).toBe('Monid key rejected')
    expect(monidKeyLine({ configured: true, error: 'Could not reach Monid.' })).toBe('Monid key saved, not checked')
  })

  it('shows the organization managed chip only when monid keys are in managedKeys', () => {
    const unlocked = renderToStaticMarkup(<MonidPrepSection settings={sampleSettings()} patch={vi.fn()} />)
    expect(unlocked).not.toContain('Managed by your organization')
    const locked = renderToStaticMarkup(
      <MonidPrepSection
        settings={sampleSettings({ managedKeys: ['monidPrepEnabled', 'monidAutoSecondBrain'] })}
        patch={vi.fn()}
      />
    )
    expect(locked).toContain('Managed by your organization')
  })
})
