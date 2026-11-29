import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../../test-helpers/module-source'
import { searchSettingsTabs } from './settings-tabs'

// FRI-02: the named index slots follow the machine's own time zone, so Settings must not name a fixed one.
describe('Brain consolidation copy says local time', () => {
  const { text } = readModuleSource(__dirname, './IntelligenceTab')

  it('names the slots in local time, never in America/Toronto', () => {
    expect(text).not.toContain('America/Toronto')
    expect(text).toContain('06:00 · 12:00 · 18:00 local time')
    expect(text).toContain('Named slots stay 06:00, 12:00, and 18:00 local time.')
    expect(text).toContain('The named 06:00 / 12:00 / 18:00 local-time index still runs.')
  })

  it('does not claim indexed meetings before the list has loaded', () => {
    expect(text).toContain('Checking saved meetings.')
    expect(text).toContain('No meetings indexed yet.')
    expect(text).not.toContain('Graphs and insights from your indexed meetings.')
  })

  it('finds the Brain tab by "local time" and no longer by the old zone', () => {
    expect(searchSettingsTabs('local time').map((t) => t.id)).toContain('intelligence')
    expect(searchSettingsTabs('america/toronto')).toEqual([])
  })
})
