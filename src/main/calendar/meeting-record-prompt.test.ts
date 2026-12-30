import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC, type CalendarEvent } from '@shared/ipc'

const showQuietNotification = vi.fn()

vi.mock('../quiet-output', () => ({
  showQuietNotification: (...args: unknown[]) => showQuietNotification(...args)
}))

import { sendMeetingRecordPrompt } from './meeting-record-prompt'

const sampleEvent: CalendarEvent = {
  subject: 'Client Discovery',
  start: '2026-12-16T15:00:00.000Z',
  end: '2026-12-16T15:30:00.000Z',
  allDay: false,
  online: true,
  attendees: 3
}

describe('sendMeetingRecordPrompt', () => {
  beforeEach(() => {
    showQuietNotification.mockReset()
  })

  it('sends both the in-app IPC prompt and an interactive OS notification with Record action', () => {
    const send = vi.fn()
    const reveal = vi.fn()
    const startRecording = vi.fn()
    const fakeWin = {
      isDestroyed: () => false,
      isVisible: () => false,
      webContents: { send }
    } as unknown as Electron.BrowserWindow

    const sent = sendMeetingRecordPrompt(
      sampleEvent,
      {
        isRecording: () => false,
        getWindow: () => fakeWin,
        onboardingDone: () => true,
        startRecording,
        reveal
      },
      1_700_000_000_000
    )

    expect(sent).toBe(true)
    expect(send).toHaveBeenCalledWith(IPC.meetingRecordPrompt, {
      meetingKey: 'Client Discovery@2026-12-16T15:00:00.000Z',
      subject: 'Client Discovery',
      startIso: '2026-12-16T15:00:00.000Z',
      promptedAtMs: 1_700_000_000_000
    })
    expect(reveal).toHaveBeenCalledTimes(1)
    expect(showQuietNotification).toHaveBeenCalledTimes(1)
    const opts = showQuietNotification.mock.calls[0]?.[0] as {
      title: string
      body: string
      actions?: { text: string }[]
      onAction?: (idx: number) => void
    }
    expect(opts.title).toBe('Meeting starting now')
    expect(opts.body).toBe('Client Discovery. Start recording?')
    expect(opts.actions?.map((a) => a.text)).toEqual(['Record', 'Not now'])

    opts.onAction?.(1)
    expect(startRecording).not.toHaveBeenCalled()
    opts.onAction?.(0)
    expect(startRecording).toHaveBeenCalledTimes(1)
  })

  it.each([
    { isPrivate: true },
    { sensitivity: 'confidential' }
  ])('keeps a private or confidential title out of the card in the app (%o)', (marking) => {
    const send = vi.fn()
    const fakeWin = { isDestroyed: () => false, isVisible: () => true, webContents: { send } }
    sendMeetingRecordPrompt(
      { ...sampleEvent, subject: 'Quarterly plan', ...marking } as CalendarEvent,
      {
        isRecording: () => false,
        getWindow: () => fakeWin as unknown as Electron.BrowserWindow,
        onboardingDone: () => true,
        startRecording: vi.fn(),
        reveal: vi.fn()
      },
      1_700_000_000_000
    )
    expect(send).toHaveBeenCalledWith(IPC.meetingRecordPrompt, {
      meetingKey: 'A private meeting@2026-12-16T15:00:00.000Z',
      subject: 'A private meeting',
      startIso: '2026-12-16T15:00:00.000Z',
      promptedAtMs: 1_700_000_000_000
    })
  })

  it('does nothing when Metis is already recording', () => {
    const sent = sendMeetingRecordPrompt(sampleEvent, {
      isRecording: () => true,
      getWindow: () => null,
      onboardingDone: () => true,
      startRecording: vi.fn(),
      reveal: vi.fn()
    })
    expect(sent).toBe(false)
    expect(showQuietNotification).not.toHaveBeenCalled()
  })
})
