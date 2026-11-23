import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { MeetingSendConsentCard } from './MeetingSendConsentCard'

describe('meeting send consent card', () => {
  it('renders the right-edge Agree and Don\'t send actions', () => {
    const html = renderToStaticMarkup(<MeetingSendConsentCard onAgree={vi.fn()} onDecline={vi.fn()} />)
    expect(html).toContain('role="dialog"')
    expect(html).toContain('Send this meeting?')
    expect(html).toContain('It stays on this Mac until you agree.')
    expect(html).toContain('Agree and send')
    expect(html).toMatch(/Don(?:'|&#x27;)t send/)
    expect(html).toContain('meeting-send-card')
    expect(html).not.toContain('auto-agree')
  })

  it('pops in from the right and keeps reduced motion still', () => {
    const css = readFileSync(join(__dirname, '../styles/meeting-send-card.css'), 'utf8')
    expect(css).toContain('translateX(28px)')
    expect(css).toContain('prefers-reduced-motion: reduce')
    expect(css).toContain('animation: none')
    expect(css).toContain('var(--glass-fill)')
    expect(css).toContain('var(--ease-spring)')
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
  })
})
