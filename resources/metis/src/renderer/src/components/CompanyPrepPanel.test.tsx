import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IntelBrief, IntelTestReply } from '@shared/live-coach/company-intel'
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
})
