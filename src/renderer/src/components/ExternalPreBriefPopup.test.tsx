import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { ExternalPreBriefPayload } from '@shared/external-prebrief'
import { readModuleSource } from '../../../test-helpers/module-source'
import { ExternalPreBriefPopup, isExternalPreBriefOverlayHidden, remainingPreBriefMs } from './ExternalPreBriefPopup'

const FULL_PAYLOAD: ExternalPreBriefPayload = {
  meetingKey: 'Acme Discovery@2026-11-30T15:00:00.000Z',
  subject: 'Acme Discovery',
  startIso: '2026-11-30T15:00:00.000Z',
  minutesUntil: 5,
  company: 'Acme Corp',
  externalDomains: ['acme.com'],
  attendees: [
    { name: 'Alice Martin', role: 'VP Engineering', domain: 'acme.com' },
    { name: 'Bob Chen', role: null, domain: 'acme.com' }
  ],
  deals: [{ name: 'Cloud Migration', stage: 'Proposal' }],
  lastMeeting: {
    date: '2026-11-18',
    recap: 'Aligned on security review milestones.',
    followUps: ['Send updated SOW']
  },
  win: 'Delivered 40% faster rollout for FinTech peer.',
  fallbackLine: null
}

describe('ExternalPreBriefPopup', () => {
  it('renders nothing when payload is null or overlayHidden is true', () => {
    const html = renderToStaticMarkup(
      <ExternalPreBriefPopup payload={null} onDismiss={vi.fn()} onOpenCoach={vi.fn()} />
    )
    expect(html).toBe('')
    const hiddenHtml = renderToStaticMarkup(
      <ExternalPreBriefPopup payload={FULL_PAYLOAD} onDismiss={vi.fn()} onOpenCoach={vi.fn()} overlayHidden />
    )
    expect(hiddenHtml).toBe('')
  })

  it('marks Start Listen, and only Start Listen, as a click that may start listening', () => {
    const html = renderToStaticMarkup(
      <ExternalPreBriefPopup payload={FULL_PAYLOAD} onDismiss={vi.fn()} onOpenCoach={vi.fn()} onStartListen={vi.fn()} />
    )
    const marked = html.match(/<button[^>]*data-metis-meeting-start[^>]*>[^<]*/g) ?? []
    expect(marked).toHaveLength(1)
    expect(marked[0]).toContain('Start Listen')
  })

  it('syncs stealth styling and visibility badge with contentProtection', () => {
    const privateHtml = renderToStaticMarkup(
      <ExternalPreBriefPopup payload={FULL_PAYLOAD} onDismiss={vi.fn()} onOpenCoach={vi.fn()} stealth />
    )
    expect(privateHtml).toContain('aw-hidden-rainbow')
    expect(privateHtml).toContain('data-stealth="true"')
    expect(privateHtml).toContain('data-prebrief-visibility="private"')
    expect(privateHtml).toContain('Hidden from screen share')

    const visibleHtml = renderToStaticMarkup(
      <ExternalPreBriefPopup payload={FULL_PAYLOAD} onDismiss={vi.fn()} onOpenCoach={vi.fn()} stealth={false} />
    )
    expect(visibleHtml).not.toContain('aw-hidden-rainbow')
    expect(visibleHtml).toContain('data-stealth="false"')
    expect(visibleHtml).toContain('data-prebrief-visibility="visible"')
    expect(visibleHtml).toContain('Visible')
  })

  it('renders countdown pill, company badge, attendees, deals, last meeting, win, and action buttons', () => {
    const html = renderToStaticMarkup(
      <ExternalPreBriefPopup payload={FULL_PAYLOAD} onDismiss={vi.fn()} onOpenCoach={vi.fn()} />
    )
    expect(html).toContain('glass-strong')
    expect(html).toContain('role="region"')
    expect(html).toContain('Starts in 5 min')
    expect(html).toContain('Acme Corp')
    expect(html).toContain('Acme Discovery')
    expect(html).toContain('Alice Martin')
    expect(html).toContain('VP Engineering')
    expect(html).toContain('Bob Chen')
    expect(html).toContain('acme.com')
    expect(html).toContain('Cloud Migration')
    expect(html).toContain('Proposal')
    expect(html).toContain('2026-11-18')
    expect(html).toContain('Aligned on security review milestones.')
    expect(html).toContain('Send updated SOW')
    expect(html).toContain('Delivered 40% faster rollout for FinTech peer.')
    expect(html).toContain('Open Coach')
    expect(html).toContain('Dismiss')
    expect(html).toContain('Dismiss pre-meeting recap')
    expect(html).not.toContain('\u2014')
  })

  it('renders the clean first-meeting fallback line when there is no Brain history', () => {
    const firstMeeting: ExternalPreBriefPayload = {
      ...FULL_PAYLOAD,
      deals: [],
      lastMeeting: null,
      win: null,
      fallbackLine: 'First tracked meeting with Acme Corp'
    }
    const html = renderToStaticMarkup(
      <ExternalPreBriefPopup payload={firstMeeting} onDismiss={vi.fn()} onOpenCoach={vi.fn()} />
    )
    expect(html).toContain('First tracked meeting with Acme Corp')
    expect(html).not.toContain('Open deals')
    expect(html).not.toContain('Last meeting')
  })

  it('computes auto-dismiss delay until startIso with 0 floor and 10-minute invalid fallback', () => {
    const now = Date.parse('2026-11-30T14:55:00.000Z')
    expect(remainingPreBriefMs('2026-11-30T15:00:00.000Z', now)).toBe(5 * 60_000)
    expect(remainingPreBriefMs('2026-11-30T14:50:00.000Z', now)).toBe(0)
    expect(remainingPreBriefMs('not-a-date', now)).toBe(10 * 60_000)
  })

  it('renders Monid LinkedIn attendee enrichment and company 360 snapshot when present', () => {
    const enriched: ExternalPreBriefPayload = {
      ...FULL_PAYLOAD,
      attendees: [
        {
          name: 'Alice Martin',
          role: 'VP Engineering',
          domain: 'acme.com',
          headline: 'VP Engineering at Acme Corp | Cloud & AI',
          seniority: 'VP',
          linkedinUrl: 'https://www.linkedin.com/in/alice-martin',
          pastRole: 'Director of Cloud at Beta Tech'
        }
      ],
      companySnapshot: {
        industry: 'Software Development',
        companySize: '2,450 employees',
        headquarters: 'Paris, France',
        linkedinUrl: 'https://www.linkedin.com/company/acme-corp',
        techStack: ['sap', 'salesforce', 'azure'],
        latestPost: 'Launching European AI governance center'
      }
    }
    const html = renderToStaticMarkup(
      <ExternalPreBriefPopup payload={enriched} onDismiss={vi.fn()} onOpenCoach={vi.fn()} />
    )
    expect(html).toContain('VP Engineering at Acme Corp | Cloud &amp; AI')
    expect(html).toContain('https://www.linkedin.com/in/alice-martin')
    expect(html).toContain('Director of Cloud at Beta Tech')
    expect(html).toContain('Company 360')
    expect(html).toContain('sap, salesforce, azure')
    expect(html).toContain('Launching European AI governance center')
  })

  it('uses CSS tokens only (zero hex literals) and binds Escape key dismissal', () => {
    const source = readModuleSource(__dirname, './ExternalPreBriefPopup').text
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(source).not.toContain('\u2014')
    expect(source).toContain("event.key === 'Escape'")
  })

  it('declares all App.tsx React hooks strictly before the gateView early return (prevents React #310)', () => {
    const appSource = readModuleSource(__dirname, '../App').text
    const gateIdx = appSource.indexOf('if (gateView) return gateView')
    expect(gateIdx).toBeGreaterThan(0)
    const afterGate = appSource.slice(gateIdx)
    expect(afterGate).not.toMatch(/\buse(?:State|Effect|Callback|Memo|Ref|LayoutEffect|Id|Reducer|Context)\s*\(/)
  })
})

describe('isExternalPreBriefOverlayHidden (parked Hide layout)', () => {
  it('hides the popup when Hide layout is parked at rest even though overlayPeeked is false', () => {
    const hidden = isExternalPreBriefOverlayHidden({
      overlayPeeked: false,
      overlayLayout: 'hide',
      overlaySurfaceRevealed: false,
      overlaySpring: 'rest'
    })
    expect(hidden).toBe(true)
    const html = renderToStaticMarkup(
      <ExternalPreBriefPopup payload={FULL_PAYLOAD} onDismiss={vi.fn()} onOpenCoach={vi.fn()} overlayHidden={hidden} />
    )
    expect(html).toBe('')
  })

  it('shows the popup when Hide layout is revealed or when Bar layout rests visible', () => {
    expect(
      isExternalPreBriefOverlayHidden({
        overlayPeeked: false,
        overlayLayout: 'hide',
        overlaySurfaceRevealed: true,
        overlaySpring: 'settled'
      })
    ).toBe(false)
    expect(
      isExternalPreBriefOverlayHidden({
        overlayPeeked: false,
        overlayLayout: 'bar',
        overlaySurfaceRevealed: false,
        overlaySpring: 'rest'
      })
    ).toBe(false)
  })

  it('does not say a meeting will be filed or templated when nothing does either', () => {
    const html = renderToStaticMarkup(
      <ExternalPreBriefPopup
        payload={{ ...FULL_PAYLOAD, filingTarget: 'Clients/Acme', suggestedTemplate: { id: 'topics', name: 'Topics' } }}
        onDismiss={vi.fn()}
        onOpenCoach={vi.fn()}
      />
    )
    expect(html).not.toContain('Files to')
    expect(html).not.toContain('Template:')
  })
})
