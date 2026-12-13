import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { composeBrief, type BriefResult } from '@shared/live-coach/brief'
import { deferred, mountComponent, textOf, type Mounted } from '../../test-helpers/hook-runtime'
import { CoachBriefCard, CoachBriefView } from './CoachBriefCard'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const REFRESHED = new Date(2026, 10, 19, 14, 5).getTime()
const READY: BriefResult = {
  kind: 'ready',
  brief: composeBrief(
    {
      meetingKey: '1700000600000',
      company: 'Acme Corp',
      lastMeeting: { text: 'Acme kickoff', source: 'Acme kickoff', date: '2026-11-10' },
      commitments: [
        { by: 'you', fact: { text: 'Send the pricing proposal', source: 'Acme kickoff', date: '2026-11-10' } },
        { by: 'them', fact: { text: 'Send the security questionnaire', source: 'Acme kickoff', date: '2026-11-10' } }
      ],
      people: [{ name: 'Dana Reyes', role: 'VP Operations' }],
      objections: [{ text: 'Worried about rollout speed', source: 'Acme kickoff', date: null }]
    },
    REFRESHED
  )
}

let mounted: Mounted<Record<string, never>> | null
let briefGet: ReturnType<typeof vi.fn>
let briefRefresh: ReturnType<typeof vi.fn>
let due: Array<(meetingKey: string) => void>

function mountCard(get: BriefResult | Promise<BriefResult> = READY, bridge = true): Mounted<Record<string, never>> {
  briefGet = vi.fn(async () => get)
  briefRefresh = vi.fn(async () => READY)
  due = []
  vi.stubGlobal('window', {
    toto: bridge
      ? {
          liveCoach: {
            briefGet,
            briefRefresh,
            onBriefDue: vi.fn((fn: (meetingKey: string) => void) => {
              due.push(fn)
              return () => undefined
            })
          }
        }
      : {}
  })
  mounted = mountComponent(CoachBriefCard as () => unknown, {})
  return mounted
}
const buttons = (m: Mounted<Record<string, never>>): Array<{ label: string; click(): void }> =>
  m
    .all()
    .filter((e) => e.type === 'button')
    .map((e) => ({ label: textOf(e).trim(), click: () => e.props.onClick() }))
const press = async (m: Mounted<Record<string, never>>, label: string): Promise<void> => {
  const found = buttons(m).find((b) => b.label === label)
  expect(found, `button ${label}`).toBeDefined()
  found?.click()
  await m.settle()
}

beforeEach(() => {
  mounted = null
})
afterEach(() => {
  mounted?.unmount()
  vi.unstubAllGlobals()
})

describe('CoachBriefCard', () => {
  it('is one small button until it is opened, and asks main for nothing before that', async () => {
    const m = mountCard()
    await m.settle()
    expect(buttons(m).map((b) => b.label)).toEqual(['Pre-call brief'])
    expect(briefGet).not.toHaveBeenCalled()
    expect(briefRefresh).not.toHaveBeenCalled()
  })

  it('opens on a click, asks once, and puts a [meeting, date] citation on every fact and question', async () => {
    const m = mountCard()
    await press(m, 'Pre-call brief')
    expect(briefGet).toHaveBeenCalledTimes(1)
    const text = m.text()
    expect(text).toContain('Acme Corp')
    expect(text).toContain('Dana Reyes, VP Operations')
    expect(text).toContain('Send the pricing proposal [Acme kickoff, 2026-11-10]')
    expect(text).toContain('Send the security questionnaire [Acme kickoff, 2026-11-10]')
    expect(text).toContain('Worried about rollout speed [Acme kickoff, undated]')
    expect(text).toContain('[Acme kickoff, 2026-11-10]')
    const items = m.all().filter((e) => e.type === 'li')
    const cited = items.filter((li) => /\[[^\]]+, (\d{4}-\d{2}-\d{2}|undated)\]/.test(textOf(li)))
    // last meeting, two commitments, one concern and the three questions each carry a citation; the person does not
    expect(cited).toHaveLength(items.length - 1)
  })

  it('shows a promise by another named person under its own heading, with the name and the citation', async () => {
    const withOther: BriefResult = {
      kind: 'ready',
      brief: {
        ...(READY as Extract<BriefResult, { kind: 'ready' }>).brief,
        commitments: [
          { by: 'other', fact: { text: 'Lee Chen: Send the audit', source: 'Acme kickoff', date: '2026-11-10' } }
        ]
      }
    }
    const m = mountCard(withOther)
    await press(m, 'Pre-call brief')
    expect(m.text()).toContain('Also promised')
    expect(m.text()).toContain('Lee Chen: Send the audit [Acme kickoff, 2026-11-10]')
    expect(m.text()).not.toContain('You promised')
    expect(m.text()).not.toContain('They promised')
  })

  it('shows when the brief was last refreshed', async () => {
    const m = mountCard()
    await press(m, 'Pre-call brief')
    const time = new Date(REFRESHED).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    expect(m.text()).toContain(`Last refreshed ${time}`)
  })

  it('Refresh rebuilds it through the refresh channel', async () => {
    const m = mountCard()
    await press(m, 'Pre-call brief')
    await press(m, 'Refresh')
    expect(briefRefresh).toHaveBeenCalledTimes(1)
    expect(briefGet).toHaveBeenCalledTimes(1)
  })

  it('Close puts it back to the one button', async () => {
    const m = mountCard()
    await press(m, 'Pre-call brief')
    await press(m, 'Close brief')
    expect(buttons(m).map((b) => b.label)).toEqual(['Pre-call brief'])
  })

  it('opens by itself when main says the meeting is near, and loads the brief', async () => {
    const m = mountCard()
    await m.settle()
    expect(due).toHaveLength(1)
    due[0]!('1700000600000')
    await m.settle()
    expect(briefGet).toHaveBeenCalledTimes(1)
    expect(m.text()).toContain('Acme Corp')
  })

  it('says there is nothing on file for an empty answer, and that it is unavailable otherwise', async () => {
    const empty = mountCard({ kind: 'empty' })
    await press(empty, 'Pre-call brief')
    expect(empty.text()).toContain('Nothing on file for this meeting yet.')
    empty.unmount()
    const unavailable = mountCard({ kind: 'unavailable' })
    await press(unavailable, 'Pre-call brief')
    expect(unavailable.text()).toContain('The brief is not available right now.')
  })

  it('says it is unavailable when the page has no bridge', async () => {
    const m = mountCard(READY, false)
    await press(m, 'Pre-call brief')
    expect(m.text()).toContain('The brief is not available right now.')
  })

  it('shows a loading line until main answers, and ignores an answer that lands after it was closed', async () => {
    const late = deferred<BriefResult>()
    const m = mountCard(late.promise)
    await press(m, 'Pre-call brief')
    expect(m.text()).toContain('Reading your notes.')
    m.unmount()
    late.resolve(READY)
    await Promise.resolve()
    expect(m.text()).not.toContain('Acme Corp')
  })

  it('renders Company Intel citations as clickable verified external links with a source count badge', () => {
    const view = mountComponent(
      CoachBriefView as never,
      {
        brief: {
          shown: true,
          loading: false,
          result: READY,
          intel: {
            company: 'Acme Corp',
            generatedAtMs: REFRESHED,
            bullets: [
              {
                text: 'Acme expands European AI hub',
                tip: 'Ask about Paris hiring',
                sourceId: 'gdelt-news',
                sourceName: 'BBC',
                date: '2026-12-08',
                url: 'https://www.bbc.com/news/acme-ai'
              },
              {
                text: 'Acme raises $150M Series D',
                tip: '',
                sourceId: 'publisher-feeds',
                sourceName: 'Forbes',
                date: '2026-12-05',
                url: 'https://www.forbes.com/sites/acme-series-d'
              },
              {
                text: 'Unsafe link degrades to plain text',
                tip: '',
                sourceId: 'gdelt-news',
                sourceName: 'Reuters',
                date: '2026-12-04',
                url: 'javascript:alert(1)'
              }
            ]
          },
          open: vi.fn(),
          close: vi.fn(),
          refresh: vi.fn()
        }
      } as never
    )
    expect(view.text()).toContain('3 sources')
    const links = view.all().filter((e) => e.type === 'a' && e.props['data-intel-citation-link'])
    expect(links).toHaveLength(2)
    expect(links[0]?.props.href).toBe('https://www.bbc.com/news/acme-ai')
    expect(links[0]?.props.target).toBe('_blank')
    expect(links[0]?.props.rel).toBe('noopener noreferrer')
    expect(textOf(links[0]!)).toContain('BBC, 8 Dec')
    expect(links[1]?.props.href).toBe('https://www.forbes.com/sites/acme-series-d')
    expect(textOf(links[1]!)).toContain('Forbes, 5 Dec')
    expect(view.text()).toContain('Reuters, 4 Dec')
    view.unmount()
  })
})
