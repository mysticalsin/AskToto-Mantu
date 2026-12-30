import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IntelBrief, IntelTestReply } from '@shared/live-coach/company-intel'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { deferred, mountComponent, textOf, type Mounted } from '../test-helpers/hook-runtime'
import {
  CompanyPrepPanel,
  buildConversationOpeners,
  formatBriefForClipboard,
  type CompanyPrepPanelProps
} from './CompanyPrepPanel'

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const SAMPLE_BRIEF: IntelBrief = {
  company: 'Airbus',
  generatedAtMs: Date.parse('2026-12-08T10:00:00Z'),
  bullets: [
    {
      text: 'Airbus wins 40-jet order across European carriers',
      tip: 'Ask about delivery capacity',
      sourceId: 'gdelt-news',
      sourceName: 'Reuters',
      date: '2026-12-06',
      url: 'https://www.reuters.com/business/aerospace-defense/airbus-order'
    },
    {
      text: 'Airbus expands Toulouse hydrogen propulsion lab',
      tip: '',
      sourceId: 'publisher-feeds',
      sourceName: 'BBC',
      date: '2026-12-05',
      url: 'https://www.bbc.com/news/articles/airbus-lab'
    },
    {
      text: 'Airbus raises R&D funding for next-generation avionics',
      tip: '',
      sourceId: 'gdelt-news',
      sourceName: 'Financial Times',
      date: '2026-12-04',
      url: 'https://www.ft.com/content/airbus-avionics'
    },
    {
      text: 'Airbus names new procurement lead in Munich',
      tip: '',
      sourceId: 'gdelt-news',
      sourceName: 'Forbes',
      date: '2026-12-02',
      url: 'https://www.forbes.com/sites/airbus-lead'
    }
  ]
}

let mounted: Mounted<CompanyPrepPanelProps> | null = null

beforeEach(() => {
  mounted = null
})

afterEach(() => {
  mounted?.unmount()
  vi.unstubAllGlobals()
})

function findButton(m: Mounted<CompanyPrepPanelProps>, label: string) {
  return m
    .all()
    .filter((e) => e.type === 'button')
    .find((e) => textOf(e).trim() === label)
}

describe('buildConversationOpeners', () => {
  it('synthesizes up to 3 crisp openers from verified headlines with zero em dashes', () => {
    const openers = buildConversationOpeners(SAMPLE_BRIEF)
    expect(openers).toHaveLength(3)
    for (const line of openers) {
      expect(line).not.toContain('\u2014')
      expect(line.endsWith('?')).toBe(true)
    }
    expect(openers[0]).toContain('Reuters')
    expect(openers[1]).toContain('BBC')
    expect(openers[2]).toContain('Financial Times')
  })
})

describe('formatBriefForClipboard', () => {
  it('formats headlines with citations, links, and numbered openers cleanly', () => {
    const openers = buildConversationOpeners(SAMPLE_BRIEF)
    const formatted = formatBriefForClipboard('Airbus', SAMPLE_BRIEF, openers)
    expect(formatted).toContain('Company prep: Airbus')
    expect(formatted).toContain('Verified headlines:')
    expect(formatted).toContain('[Reuters, 6 Dec]')
    expect(formatted).toContain('https://www.reuters.com/business/aerospace-defense/airbus-order')
    expect(formatted).toContain('Conversation openers:')
    expect(formatted).toContain('1. ')
    expect(formatted).not.toContain('\u2014')
  })
})

describe('CompanyPrepPanel', () => {
  it('auto-fetches initialCompany, renders clickable cited headlines, 3 openers, matching meetings, and actions', async () => {
    const lookupCompany = vi.fn(async (): Promise<IntelTestReply> => ({ kind: 'ready', brief: SAMPLE_BRIEF }))
    const onOpenMeeting = vi.fn()
    const onPinToScratchpad = vi.fn()
    const writeText = vi.fn(async () => undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })

    mounted = mountComponent(CompanyPrepPanel, {
      initialCompany: 'Airbus',
      lookupCompany,
      recentMeetings: [
        { id: 'm1', title: 'Airbus Q4 Architecture Review', date: '2026-11-28' },
        { id: 'm2', title: 'Internal Weekly Sync', date: '2026-12-01' }
      ],
      onOpenMeeting,
      onPinToScratchpad
    })
    await mounted.settle()

    expect(lookupCompany).toHaveBeenCalledWith('Airbus')
    expect(mounted.text()).toContain('Airbus')
    expect(mounted.text()).toContain('4 sources')
    expect(mounted.text()).toContain('Airbus wins 40-jet order across European carriers')

    const links = mounted.all().filter((e) => e.type === 'a' && e.props['data-prep-citation-link'])
    expect(links).toHaveLength(4)
    expect(links[0]!.props.href).toBe('https://www.reuters.com/business/aerospace-defense/airbus-order')

    expect(mounted.text()).toContain('Airbus Q4 Architecture Review')
    expect(mounted.text()).not.toContain('Internal Weekly Sync')

    const meetingBtn = findButton(mounted, 'Airbus Q4 Architecture Review2026-11-28')
    expect(meetingBtn).toBeDefined()
    meetingBtn!.props.onClick()
    expect(onOpenMeeting).toHaveBeenCalledWith('m1')

    const copyBtn = findButton(mounted, 'Copy brief')
    expect(copyBtn).toBeDefined()
    copyBtn!.props.onClick()
    await mounted.settle()
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(mounted.text()).toContain('Copied')

    const pinBtn = findButton(mounted, 'Pin to scratchpad')
    expect(pinBtn).toBeDefined()
    pinBtn!.props.onClick()
    await mounted.settle()
    expect(onPinToScratchpad).toHaveBeenCalledTimes(1)
    expect(onPinToScratchpad.mock.calls[0]![0]).toContain('Company prep: Airbus')
    expect(mounted.text()).toContain('Pinned')
  })

  it('shows 1-click Enable major media sources when reply is off, then auto-retries lookup', async () => {
    const lookupCompany = vi
      .fn<CompanyPrepPanelProps['lookupCompany'] & ((c: string) => Promise<IntelTestReply>)>()
      .mockResolvedValueOnce({ kind: 'off', brief: null })
      .mockResolvedValueOnce({ kind: 'ready', brief: SAMPLE_BRIEF })
    const onEnableMajorMedia = vi.fn(async () => undefined)

    mounted = mountComponent(CompanyPrepPanel, {
      initialCompany: 'Airbus',
      lookupCompany,
      onEnableMajorMedia
    })
    await mounted.settle()

    expect(mounted.text()).toContain('Enable major media sources')
    const enableBtn = findButton(mounted, 'Enable major media sources')
    expect(enableBtn).toBeDefined()
    enableBtn!.props.onClick()
    await mounted.settle()

    expect(onEnableMajorMedia).toHaveBeenCalledTimes(1)
    expect(lookupCompany).toHaveBeenCalledTimes(2)
    expect(mounted.text()).toContain('4 sources')
  })

  it('handles empty, error with retry, and drops stale out-of-order lookups', async () => {
    const first = deferred<IntelTestReply>()
    const second = deferred<IntelTestReply>()
    const lookupCompany = vi
      .fn<(company: string) => Promise<IntelTestReply>>()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise)
      .mockRejectedValueOnce(new Error('network down'))

    mounted = mountComponent(CompanyPrepPanel, { lookupCompany })
    const input = mounted.one((e) => e.type === 'input', 'company input')
    input.props.onChange({ target: { value: 'OldCo' } })
    await mounted.settle()

    findButton(mounted, 'Go')!.props.onClick()
    await mounted.settle()
    expect(mounted.text()).toContain('Looking up OldCo...')

    // Start a second lookup before the first settles
    mounted.one((e) => e.type === 'input', 'company input').props.onChange({ target: { value: 'Airbus' } })
    await mounted.settle()
    findButton(mounted, 'Go')!.props.onClick()
    await mounted.settle()

    // Resolve the second lookup first, then let the stale first lookup land
    second.resolve({ kind: 'empty', brief: null })
    await mounted.settle()
    expect(mounted.text()).toContain('No recent verified coverage found for Airbus.')

    first.resolve({ kind: 'ready', brief: SAMPLE_BRIEF })
    await mounted.settle()
    // Stale OldCo result must not overwrite Airbus empty state
    expect(mounted.text()).toContain('No recent verified coverage found for Airbus.')

    // Trigger error path
    findButton(mounted, 'Go')!.props.onClick()
    await mounted.settle()
    expect(mounted.text()).toContain('Could not complete the lookup for Airbus.')
    expect(findButton(mounted, 'Retry')).toBeDefined()
  })

  it('defaults to window.toto.liveCoach.intelTest when lookupCompany prop is omitted', async () => {
    const intelTest = vi.fn(async (): Promise<IntelTestReply> => ({ kind: 'ready', brief: SAMPLE_BRIEF }))
    vi.stubGlobal('window', { toto: { liveCoach: { intelTest } } })

    mounted = mountComponent(CompanyPrepPanel, { initialCompany: 'Airbus' })
    await mounted.settle()

    expect(intelTest).toHaveBeenCalledWith('Airbus')
    expect(mounted.text()).toContain('4 sources')
  })

  it('guards against duplicate casing-only auto-lookups and keeps stale brief visible while refreshing', async () => {
    const refresh = deferred<IntelTestReply>()
    const lookupCompany = vi
      .fn<(company: string) => Promise<IntelTestReply>>()
      .mockResolvedValueOnce({ kind: 'ready', brief: SAMPLE_BRIEF })
      .mockImplementationOnce(() => refresh.promise)

    mounted = mountComponent(CompanyPrepPanel, {
      initialCompany: 'airbus',
      lookupCompany
    })
    await mounted.settle()
    expect(lookupCompany).toHaveBeenCalledTimes(1)

    // Casing normalization ("airbus" -> "Airbus") must not trigger a duplicate lookup.
    mounted.update({ initialCompany: 'Airbus', lookupCompany })
    await mounted.settle()
    expect(lookupCompany).toHaveBeenCalledTimes(1)

    // Clicking Go while ready keeps the previous brief rendered with stale-while-revalidate state.
    const goBtn = findButton(mounted, 'Go')!
    const preventDefault = vi.fn()
    goBtn.props.onMouseDown({ preventDefault })
    expect(preventDefault).toHaveBeenCalledOnce()

    goBtn.props.onClick()
    await mounted.settle()
    expect(lookupCompany).toHaveBeenCalledTimes(2)
    expect(mounted.text()).toContain('Airbus wins 40-jet order across European carriers')
    expect(mounted.text()).not.toContain('Looking up Airbus...')
    const readyBox = mounted.one((e) => e.props['data-prep-ready'] !== undefined, 'ready box')
    expect(readyBox.props['data-prep-refreshing']).toBe('true')

    refresh.resolve({ kind: 'ready', brief: SAMPLE_BRIEF })
    await mounted.settle()
    expect(
      mounted.one((e) => e.props['data-prep-ready'] !== undefined, 'ready box').props['data-prep-refreshing']
    ).toBe('false')
  })

  it('renders compact mode with 3 headlines, 2 openers, and Show +N more toggles', async () => {
    const lookupCompany = vi.fn(async (): Promise<IntelTestReply> => ({ kind: 'ready', brief: SAMPLE_BRIEF }))
    mounted = mountComponent(CompanyPrepPanel, {
      initialCompany: 'Airbus',
      lookupCompany,
      onPinToScratchpad: vi.fn(),
      compact: true
    })
    await mounted.settle()

    const links = mounted.all().filter((e) => e.type === 'a' && e.props['data-prep-citation-link'])
    expect(links).toHaveLength(3)
    expect(findButton(mounted, 'Copy')).toBeDefined()
    expect(findButton(mounted, 'Pin')).toBeDefined()

    const moreHeadlines = mounted.one((e) => e.props['data-prep-headlines-toggle'] !== undefined, 'headlines toggle')
    expect(textOf(moreHeadlines)).toBe('Show +1 more')
    moreHeadlines.props.onClick()
    await mounted.settle()
    expect(mounted.all().filter((e) => e.type === 'a' && e.props['data-prep-citation-link'])).toHaveLength(4)

    const moreOpeners = mounted.one((e) => e.props['data-prep-openers-toggle'] !== undefined, 'openers toggle')
    expect(textOf(moreOpeners)).toBe('+1 more')
  })

  it('renders the 4-section Executive Pre-Call Dossier cleanly and includes all 4 sections on Copy and Pin', async () => {
    const dossierBrief: IntelBrief = {
      ...SAMPLE_BRIEF,
      bullets: [
        ...SAMPLE_BRIEF.bullets,
        {
          text: 'Airbus adds satellite assembly line in Stevenage',
          tip: '',
          sourceId: 'gdelt-news',
          sourceName: 'Bloomberg',
          date: '2026-12-01',
          url: 'https://www.bloomberg.com/news/articles/airbus-stevenage'
        }
      ],
      dossier: {
        newsRecap: [
          'Airbus wins 40-jet order across European carriers (Reuters, 6 Dec)',
          'Airbus expands Toulouse hydrogen propulsion lab (BBC, 5 Dec)'
        ],
        memoryContext: [
          {
            title: 'Airbus Q4 Architecture Review',
            date: '2026-11-28',
            summary: 'Send phased pilot staffing plan to Claire Laurent by Friday.',
            source: 'meeting'
          },
          {
            title: 'Airbus Account',
            date: '2026-11-20',
            summary: 'Sector: Aerospace; Open follow-up: Share engineering ramp options.',
            source: 'second-brain'
          }
        ],
        howToWorkWithThem: [
          'Continue the thread from "Airbus Q4 Architecture Review" (28 Nov) with a concrete staffing timeline.',
          'Accelerate the Toulouse hydrogen propulsion lab expansion reported by BBC with embedded engineers.',
          'Tie delivery milestones to the 40-jet order capacity ramp reported by Reuters.'
        ],
        callGamePlan: [
          'Opening hook: Reference Reuters on the 40-jet order and connect back to Airbus Q4 Architecture Review.',
          'Discovery angle: Probe delivery bottlenecks on the Toulouse hydrogen lab expansion.',
          'Watch-out: New Munich procurement lead noted by Forbes may tighten vendor criteria.',
          'Next step: Lock a 30-minute technical scoping session with Claire Laurent next week.'
        ]
      }
    }

    dossierBrief.dossier!.memoryContext.push({ title: 'Agent thread', summary: 'Plant news.', source: 'research' })

    const lookupCompany = vi.fn(async (): Promise<IntelTestReply> => ({ kind: 'ready', brief: dossierBrief }))
    const onPinToScratchpad = vi.fn()
    const writeText = vi.fn(async () => undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })

    mounted = mountComponent(CompanyPrepPanel, {
      initialCompany: 'Airbus',
      lookupCompany,
      onPinToScratchpad,
      compact: true
    })
    await mounted.settle()

    const text = mounted.text()
    expect(text).toContain('News recap')
    expect(text).toContain('Mantu Intelligence & past conversations, and research')
    expect(text).toContain('Research')
    expect(text).toContain('How we can work with them')
    expect(text).toContain('How to tackle the call')
    expect(text).toContain('Airbus Q4 Architecture Review')
    expect(text).toContain('Claire Laurent')
    expect(text).toContain('Opening hook:')
    expect(text).not.toContain('\u2014')

    // Shows up to 3 verified headlines cleanly in compact Coach Edge (zero scroll), with +2 more toggle.
    expect(mounted.all().filter((e) => e.type === 'a' && e.props['data-prep-citation-link'])).toHaveLength(3)
    const moreBtn = mounted.one((e) => e.props['data-prep-headlines-toggle'] !== undefined, 'headlines toggle')
    expect(textOf(moreBtn)).toBe('+2 more')
    moreBtn.props.onClick()
    await mounted.settle()
    expect(mounted.all().filter((e) => e.type === 'a' && e.props['data-prep-citation-link'])).toHaveLength(5)

    // Copy and Pin both include all 4 executive dossier sections.
    findButton(mounted, 'Copy')!.props.onClick()
    await mounted.settle()
    expect(writeText).toHaveBeenCalledTimes(1)
    const copiedText = (writeText.mock.calls as unknown as string[][])[0]![0]!
    expect(copiedText).toContain('News recap:')
    expect(copiedText).toContain('Mantu Intelligence & past conversations, and research:')
    expect(copiedText).toContain('- Research, Agent thread: Plant news.')
    expect(copiedText).toContain('How we can work with them:')
    expect(copiedText).toContain('How to tackle the call:')
    expect(copiedText).not.toContain('\u2014')

    findButton(mounted, 'Pin')!.props.onClick()
    await mounted.settle()
    expect(onPinToScratchpad).toHaveBeenCalledTimes(1)
    expect(onPinToScratchpad.mock.calls[0]![0]).toBe(copiedText)
  })

  it('shows quiet no-prior-history note on cold accounts and renders Second Brain-only dossiers with zero news bullets', async () => {
    const coldBrief: IntelBrief = {
      ...SAMPLE_BRIEF,
      dossier: {
        newsRecap: ['Airbus wins 40-jet order across European carriers (Reuters, 6 Dec)'],
        memoryContext: [],
        howToWorkWithThem: ['Offer execution capacity for the 40-jet order ramp reported by Reuters.'],
        callGamePlan: ['Opening hook: Cite Reuters on the 40-jet order.']
      }
    }
    const privateBrief: IntelBrief = {
      company: 'Northwind Private',
      generatedAtMs: Date.parse('2026-12-08T10:00:00Z'),
      bullets: [],
      dossier: {
        newsRecap: [],
        memoryContext: [
          {
            title: 'Northwind Steering Committee',
            date: '2026-12-01',
            summary: 'Confirm phase-2 cloud migration budget before Dec 15.',
            source: 'meeting'
          }
        ],
        howToWorkWithThem: ['Continue the Northwind Steering Committee thread on phase-2 cloud migration.'],
        callGamePlan: ['Opening hook: Pick up directly from Northwind Steering Committee (1 Dec).']
      }
    }

    const lookupCompany = vi
      .fn<(company: string) => Promise<IntelTestReply>>()
      .mockResolvedValueOnce({ kind: 'ready', brief: coldBrief })
      .mockResolvedValueOnce({ kind: 'ready', brief: privateBrief })

    mounted = mountComponent(CompanyPrepPanel, { initialCompany: 'Airbus', lookupCompany })
    await mounted.settle()
    expect(mounted.text()).toContain('No prior Mantu Intelligence history for Airbus yet.')

    mounted.one((e) => e.type === 'input', 'company input').props.onChange({ target: { value: 'Northwind Private' } })
    await mounted.settle()
    findButton(mounted, 'Go')!.props.onClick()
    await mounted.settle()

    expect(mounted.text()).toContain('Northwind Private')
    expect(mounted.text()).toContain('1 note')
    expect(mounted.text()).toContain('No recent major-media headlines found for Northwind Private.')
    expect(mounted.text()).toContain('Northwind Steering Committee')
  })

  it('uses separate copy and pin feedback timers and matches Unicode/symbol company names on word boundaries', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const lookupCompany = vi.fn(
        async (): Promise<IntelTestReply> => ({
          kind: 'ready',
          brief: { ...SAMPLE_BRIEF, company: 'Société Générale' }
        })
      )
      const onPinToScratchpad = vi.fn()
      const writeText = vi.fn(async () => undefined)
      vi.stubGlobal('navigator', { clipboard: { writeText } })

      mounted = mountComponent(CompanyPrepPanel, {
        initialCompany: 'Société Générale',
        lookupCompany,
        onPinToScratchpad,
        recentMeetings: [
          { id: 'sg-1', title: 'Société Générale Q1 Kickoff', date: '2026-12-01' },
          { id: 'sg-2', title: 'Other Société GénéraleX Sync', date: '2026-12-02' }
        ]
      })
      await mounted.settle()

      expect(mounted.text()).toContain('Société Générale Q1 Kickoff')
      expect(mounted.text()).not.toContain('Société GénéraleX Sync')

      findButton(mounted, 'Copy brief')!.props.onClick()
      await mounted.settle()
      expect(mounted.text()).toContain('Copied')

      await vi.advanceTimersByTimeAsync(500)
      findButton(mounted, 'Pin to scratchpad')!.props.onClick()
      await mounted.settle()
      expect(mounted.text()).toContain('Copied')
      expect(mounted.text()).toContain('Pinned')

      // At 1500ms after Copy (1000ms after Pin), Copy resets independently while Pin stays active.
      await vi.advanceTimersByTimeAsync(1000)
      await mounted.settle()
      expect(mounted.text()).toContain('Copy brief')
      expect(mounted.text()).toContain('Pinned')

      // 500ms later, Pin resets too.
      await vi.advanceTimersByTimeAsync(500)
      await mounted.settle()
      expect(mounted.text()).toContain('Pin to scratchpad')
    } finally {
      vi.useRealTimers()
    }
  })

  it('says the news sources are off, not that nothing was found, when none was searched', async () => {
    const brief: IntelBrief = {
      company: 'Contoso',
      generatedAtMs: 1,
      bullets: [],
      news: 'off',
      dossier: {
        newsRecap: [],
        memoryContext: [{ title: 'Contoso Review', summary: 'Asked for a plan.', source: 'meeting' }],
        howToWorkWithThem: [],
        callGamePlan: []
      }
    }
    mounted = mountComponent<CompanyPrepPanelProps>(CompanyPrepPanel, {
      initialCompany: 'Contoso',
      lookupCompany: async () => ({ kind: 'ready', brief })
    })
    await mounted.settle()
    for (const text of [mounted.text(), formatBriefForClipboard('Contoso', brief, [])]) {
      expect(text).toContain('Major media sources are currently off for Company Prep.')
      expect(text).not.toContain('No recent major-media headlines')
    }
  })

  it('says that no source could be asked, not that nothing was found', async () => {
    mounted = mountComponent<CompanyPrepPanelProps>(CompanyPrepPanel, {
      initialCompany: 'Contoso',
      lookupCompany: async () => ({ kind: 'empty', brief: null, unasked: true })
    })
    await mounted.settle()
    expect(mounted.text()).toContain(LIVE_COACH_COPY.intel.testUnasked)
    expect(mounted.text()).not.toContain('No recent verified coverage')

    const brief: IntelBrief = {
      company: 'Contoso',
      generatedAtMs: 1,
      bullets: [],
      news: 'unasked',
      dossier: {
        newsRecap: [],
        memoryContext: [{ title: 'Contoso Review', summary: 'Asked for a plan.', source: 'meeting' }],
        howToWorkWithThem: [],
        callGamePlan: []
      }
    }
    mounted.unmount()
    mounted = mountComponent<CompanyPrepPanelProps>(CompanyPrepPanel, {
      initialCompany: 'Contoso',
      lookupCompany: async () => ({ kind: 'ready', brief })
    })
    await mounted.settle()
    for (const text of [mounted.text(), formatBriefForClipboard('Contoso', brief, [])]) {
      expect(text).toContain(LIVE_COACH_COPY.intel.testUnasked)
      expect(text).not.toContain('No recent major-media headlines')
    }
  })

  it('says which sources could not be reached, not that nothing was found', async () => {
    mounted = mountComponent<CompanyPrepPanelProps>(CompanyPrepPanel, {
      initialCompany: 'Contoso',
      lookupCompany: async () => ({ kind: 'empty', brief: null, failed: ['Wikipedia', 'Job boards'] })
    })
    await mounted.settle()
    expect(mounted.text()).toContain('Could not reach: Wikipedia, Job boards.')
    expect(mounted.text()).not.toContain('No recent verified coverage')

    const brief: IntelBrief = {
      company: 'Contoso',
      generatedAtMs: 1,
      bullets: [],
      unreached: ['Wikipedia'],
      dossier: {
        newsRecap: [],
        memoryContext: [{ title: 'Contoso Review', summary: 'Asked for a plan.', source: 'meeting' }],
        howToWorkWithThem: [],
        callGamePlan: []
      }
    }
    mounted.unmount()
    mounted = mountComponent<CompanyPrepPanelProps>(CompanyPrepPanel, {
      initialCompany: 'Contoso',
      lookupCompany: async () => ({ kind: 'ready', brief })
    })
    await mounted.settle()
    for (const text of [mounted.text(), formatBriefForClipboard('Contoso', brief, [])]) {
      expect(text).toContain('Could not reach: Wikipedia.')
      expect(text).not.toContain('No recent major-media headlines')
    }
  })
})
