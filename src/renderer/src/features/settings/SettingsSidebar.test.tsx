import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SettingsSidebar } from './SettingsSidebar'
import type { ActiveTabId } from './settings-tabs'

const noop = (): void => undefined

function render(props: { tab: ActiveTabId; advancedOpen?: boolean; query?: string; matchIds?: ActiveTabId[] }): string {
  return renderToStaticMarkup(
    <SettingsSidebar
      tab={props.tab}
      query={props.query ?? ''}
      matchIds={props.matchIds ?? []}
      advancedOpen={props.advancedOpen ?? false}
      onToggleAdvanced={noop}
      onSelect={noop}
      onReport={noop}
    />
  )
}

describe('Settings focus: sidebar with Basics and a collapsed Advanced group', () => {
  it('lists the basics and a closed Advanced toggle by default (SETFOCUS AC-1)', () => {
    const html = render({ tab: 'meetings' })
    for (const id of ['meetings', 'language', 'privacy', 'profile']) {
      expect(html, id).toContain(`id="settings-tab-${id}"`)
    }
    for (const id of ['personalize', 'modes', 'ai', 'audio', 'connections', 'intelligence', 'shortcuts', 'about']) {
      expect(html, id).not.toContain(`id="settings-tab-${id}"`)
    }
    expect(html).toMatch(
      /data-settings-advanced-toggle[^>]*aria-expanded="false"|aria-expanded="false"[^>]*data-settings-advanced-toggle/
    )
    expect(html).toContain('Advanced')
  })

  it('lists every section when Advanced is open', () => {
    const html = render({ tab: 'meetings', advancedOpen: true })
    for (const id of ['personalize', 'modes', 'ai', 'audio', 'connections', 'intelligence', 'shortcuts', 'about']) {
      expect(html, id).toContain(`id="settings-tab-${id}"`)
    }
    expect(html).toMatch(
      /data-settings-advanced-toggle[^>]*aria-expanded="true"|aria-expanded="true"[^>]*data-settings-advanced-toggle/
    )
  })

  it('keeps the open Advanced section listed and selected while the group is closed', () => {
    const html = render({ tab: 'audio' })
    expect(html).toMatch(/id="settings-tab-audio"[^>]*aria-selected="true"/)
    expect(html).not.toContain('id="settings-tab-ai"')
  })

  it('lists Advanced sections that match a search', () => {
    const html = render({ tab: 'meetings', query: 'dict', matchIds: ['audio'] })
    expect(html).toContain('id="settings-tab-audio"')
    expect(html).not.toContain('id="settings-tab-ai"')
  })

  it('keeps one roving tab stop, the vertical tab list and the report shortcut', () => {
    const html = render({ tab: 'privacy', advancedOpen: true })
    expect(html.match(/role="tab"[^>]*tabindex="0"|tabindex="0"[^>]*role="tab"/g)?.length).toBe(1)
    expect(html).toContain('role="tablist"')
    expect(html).toContain('aria-orientation="vertical"')
    expect(html).toContain('data-settings-report-issue="sidebar"')
  })
})
