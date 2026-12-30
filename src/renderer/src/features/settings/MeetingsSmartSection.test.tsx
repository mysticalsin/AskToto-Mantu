import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_MEETING_DETECTION_CONFIG } from '@shared/meeting-workflows'
import { DailyDigestPanel } from '../../components/DailyDigestPanel'
import { FloatingScratchpadView } from '../../components/FloatingScratchpad'
import { QuickVoiceMemoButton } from '../../components/QuickVoiceMemoButton'
import { MeetingsSmartSection } from './MeetingsSmartSection'

describe('Track C renderer components', () => {
  it('renders MeetingsSmartSection with consent notice and templates, and offers nothing it cannot do', () => {
    const html = renderToStaticMarkup(
      <MeetingsSmartSection
        config={{ ...DEFAULT_MEETING_DETECTION_CONFIG, autoDetectCalls: true }}
        templates={[
          {
            id: 'topics',
            name: 'Topics',
            description: 'General',
            sections: ['Key Topics'],
            matchKeywords: [],
            builtIn: true
          },
          {
            id: 'custom-adr',
            name: 'ADR Review',
            description: 'Custom',
            sections: ['Context', 'Decision'],
            matchKeywords: ['adr'],
            builtIn: false
          }
        ]}
        selectedTemplateId="topics"
      />
    )

    expect(html).toContain('Call detection &amp; smart stop')
    expect(html).toContain('never starts recording silently')
    expect(html).toContain('Auto-detect calls')
    expect(html).toContain('Smart auto-stop')
    expect(html).toContain('Recap templates')
    expect(html).toContain('ADR Review')
    // Nothing files a meeting by rule, and nothing tracks call audio or matches titles to a template.
    expect(html).not.toContain('Smart auto-filing')
    expect(html).not.toContain('audio ends')
    expect(html).not.toContain('Auto-match keywords')
    expect(html).toContain('Match the meeting mode')
    expect(html).toContain('Screen Recording permission')
  })

  it('renders the scratchpad with privacy indicator and bullets when open', () => {
    const html = renderToStaticMarkup(
      <FloatingScratchpadView
        open
        notes={['Confirm Jan 15 launch', 'Ask about security sign-off']}
        earlier={[]}
        draft=""
        saving={false}
        savedFlag={false}
        hidden
        onToggleOpen={() => undefined}
        onClose={() => undefined}
        onDraftChange={() => undefined}
        onAddBullet={() => undefined}
        onRemoveBullet={() => undefined}
        onRemoveEarlier={() => undefined}
      />
    )

    expect(html).toContain('Scratchpad')
    expect(html).toContain('Hidden from screen share')
    expect(html).toContain('Confirm Jan 15 launch')
    expect(html).toContain('Ask about security sign-off')
  })

  it('renders DailyDigestPanel with counts, timeline blocks, and Copy Digest button', () => {
    const html = renderToStaticMarkup(
      <DailyDigestPanel
        digest={{
          date: '2026-12-08',
          meetingCount: 1,
          memoCount: 1,
          dictationCount: 0,
          totalWords: 42,
          blocks: [
            {
              slotStart: '09:00',
              slotEnd: '09:15',
              slotStartMs: 1_796_720_400_000,
              wordCount: 42,
              entries: [
                {
                  id: 'm1',
                  kind: 'meeting',
                  title: 'Q4 SteerCo',
                  timestamp: '2026-12-08T09:05:00Z',
                  wordCount: 30,
                  preview: 'Approved Q1 roadmap.'
                },
                {
                  id: 'v1',
                  kind: 'memo',
                  title: 'Action reminder',
                  timestamp: '2026-12-08T09:10:00Z',
                  wordCount: 12
                }
              ]
            }
          ],
          markdown: '# Daily Digest (2026-12-08)\n'
        }}
      />
    )

    expect(html).toContain('Daily Digest')
    expect(html).toContain('Copy Digest')
    expect(html).toContain('09:00 - 09:15')
    expect(html).toContain('Q4 SteerCo')
    expect(html).toContain('Action reminder')
  })

  it('renders QuickVoiceMemoButton in idle and recording states', () => {
    const idleHtml = renderToStaticMarkup(<QuickVoiceMemoButton recording={false} />)
    expect(idleHtml).toContain('Quick voice memo')
    expect(idleHtml).toContain('aria-pressed="false"')

    const recHtml = renderToStaticMarkup(<QuickVoiceMemoButton recording={true} />)
    expect(recHtml).toContain('Stop voice memo (0:00)')
    expect(recHtml).toContain('aria-pressed="true"')
  })

  it('says it is transcribing until the memo is saved', () => {
    const html = renderToStaticMarkup(<QuickVoiceMemoButton recording={false} transcribing disabled />)
    expect(html).toContain('role="status"')
    expect(html).toContain('Transcribing\u2026')
    expect(html).not.toContain('Quick voice memo')
  })
})
