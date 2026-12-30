import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { MeetingRecordPrompt } from './MeetingRecordPrompt'

describe('MeetingRecordPrompt', () => {
  const payload = {
    meetingKey: 'Weekly Sync@2026-12-16T15:00:00.000Z',
    subject: 'Weekly Sync',
    startIso: '2026-12-16T15:00:00.000Z',
    promptedAtMs: 1_700_000_000_000
  }

  it('renders subject with Record and Not now actions when idle', () => {
    const html = renderToStaticMarkup(
      <MeetingRecordPrompt payload={payload} listening={false} onRecord={vi.fn()} onDismiss={vi.fn()} />
    )
    expect(html).toContain('data-meeting-record-prompt')
    expect(html).toContain('Weekly Sync')
    expect(html).toContain('Meeting starting now. Record this call?')
    expect(html).toContain('data-meeting-record-accept')
    expect(html).toContain('data-meeting-record-dismiss')
  })

  it('marks Record, and only Record, as a click that may start listening', () => {
    const html = renderToStaticMarkup(
      <MeetingRecordPrompt payload={payload} listening={false} onRecord={vi.fn()} onDismiss={vi.fn()} />
    )
    const marked = html.match(/<button[^>]*data-metis-meeting-start[^>]*>/g) ?? []
    expect(marked).toHaveLength(1)
    expect(marked[0]).toContain('data-meeting-record-accept')
  })

  it('renders nothing once listening is already active', () => {
    const html = renderToStaticMarkup(
      <MeetingRecordPrompt payload={payload} listening={true} onRecord={vi.fn()} onDismiss={vi.fn()} />
    )
    expect(html).toBe('')
  })
})
