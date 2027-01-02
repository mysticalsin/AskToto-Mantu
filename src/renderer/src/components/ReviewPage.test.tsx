import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ReviewPage } from './ReviewPage'
import { NavigationGuardService } from '../lib/navigation-guard'

describe('a saved typed chat opened from History', () => {
  const html = renderToStaticMarkup(
    <ReviewPage
      chat={[
        { role: 'user', text: 'Tell me about herons' },
        { role: 'assistant', text: '## Herons\n\n- They wade.' },
        { role: 'user', text: 'And egrets?' }
      ]}
      meetingMeta={{ title: 'Tell me about herons', date: '2026-12-16' }}
      recap={null}
      lines={[]}
      savedPath="ask-c_00000000000000000000000000000000.md"
      saveError={null}
      isPastMeeting
      navigationGuard={new NavigationGuardService()}
      onOpenFolder={() => undefined}
      onDone={() => undefined}
    />
  )

  it('shows each question and each answer apart, the answer formatted', () => {
    expect(html.match(/<li[ >]/g)?.length).toBeGreaterThanOrEqual(4) // three turns and the answer's own list
    expect(html).toMatch(/<h2[^>]*>(<[^>]+>)*Herons/)
    expect(html).toContain('And egrets?')
    expect(html).not.toContain('## Herons')
    expect(html).toContain('Back to history')
  })

  it('has nothing that belongs to a meeting', () => {
    for (const meetingOnly of ['Speakers', 'Summary', 'Generate recap', 'Edit', 'Resume session', 'Confidential'])
      expect(html).not.toContain(meetingOnly)
  })
})
