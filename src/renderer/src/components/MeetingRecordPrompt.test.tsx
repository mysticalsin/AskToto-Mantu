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

  it('renders nothing once listening is already active', () => {
    const html = renderToStaticMarkup(
      <MeetingRecordPrompt payload={payload} listening={true} onRecord={vi.fn()} onDismiss={vi.fn()} />
    )
    expect(html).toBe('')
  })
})
