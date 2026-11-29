import { afterEach, describe, expect, it, vi } from 'vitest'

const getSources = vi.hoisted(() => vi.fn())
const getMediaAccessStatus = vi.hoisted(() => vi.fn(() => 'granted'))

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp' },
  nativeImage: {},
  desktopCapturer: { getSources },
  systemPreferences: { getMediaAccessStatus },
  powerMonitor: { on() {} }
}))

import { screenOcr } from './features/screen-ocr/host'
import { meetingOcrAllowed, pickMeetingWindowTitle, readMeetingWindowOcr } from './meeting-ui-ocr'

const SAM = 'Sam Okonkwo'

function frame(width = 320, height = 180, empty = false) {
  return {
    isEmpty: () => empty,
    getSize: () => ({ width, height }),
    toJPEG: (quality: number) => Buffer.from(`frame-${quality}`)
  }
}

function source(name: string, thumb = frame()) {
  return { name, thumbnail: thumb }
}

afterEach(() => {
  vi.useRealTimers()
  getSources.mockReset()
  getMediaAccessStatus.mockReset()
  getMediaAccessStatus.mockReturnValue('granted')
  screenOcr.readLines = async () => null
})

describe('meeting window OCR stays on device', () => {
  it('allows Windows without a screen prompt, and macOS only when already granted', () => {
    expect(meetingOcrAllowed('win32', null)).toBe(true)
    expect(meetingOcrAllowed('win32', 'denied')).toBe(true)
    expect(meetingOcrAllowed('linux', 'granted')).toBe(false)
    expect(meetingOcrAllowed('darwin', 'granted')).toBe(true)
    expect(meetingOcrAllowed('darwin', 'denied')).toBe(false)
    expect(meetingOcrAllowed('darwin', 'not-determined')).toBe(false)
    expect(meetingOcrAllowed('darwin', null)).toBe(false)
    expect(meetingOcrAllowed('darwin', 'unknown')).toBe(false)
  })

  it('picks the meeting window rather than a longer window that mentions it', () => {
    expect(pickMeetingWindowTitle([], 'Zoom Meeting')).toBeNull()
    expect(pickMeetingWindowTitle(['Zoom Meeting'], 'Z')).toBeNull()
    expect(pickMeetingWindowTitle(['Zoom Meeting'], '   ')).toBeNull()
    expect(pickMeetingWindowTitle(['Notes'], 'Zoom Meeting')).toBeNull()
    const names = ['Notes - Zoom Meeting notes', 'Zoom Meeting', 'Chat']
    expect(pickMeetingWindowTitle(names, '  Zoom Meeting  ')).toBe('Zoom Meeting')
    const dirty = ['Zoom Meeting', null as unknown as string]
    expect(pickMeetingWindowTitle(dirty, 'Zoom Meeting')).toBe('Zoom Meeting')
  })

  it('does not capture when the title is missing or Screen Recording is not granted', async () => {
    getMediaAccessStatus.mockReturnValue('denied')
    await expect(readMeetingWindowOcr({ atMs: 1, title: 'Zoom Meeting' })).resolves.toEqual([])
    expect(getSources).not.toHaveBeenCalled()
    getMediaAccessStatus.mockImplementation(() => {
      throw new Error('probe down')
    })
    await expect(readMeetingWindowOcr({ atMs: 1, title: 'Zoom Meeting' })).resolves.toEqual([])
    expect(getSources).not.toHaveBeenCalled()
    getMediaAccessStatus.mockReturnValue('granted')
    await expect(readMeetingWindowOcr({ atMs: 1, title: ' ' })).resolves.toEqual([])
    await expect(readMeetingWindowOcr({ atMs: 1 })).resolves.toEqual([])
    expect(getSources).not.toHaveBeenCalled()
  })

  it('returns no name for a missing, blank, tiny, or failed frame', async () => {
    getSources.mockResolvedValue([])
    await expect(readMeetingWindowOcr({ atMs: 1, title: 'Zoom Meeting' })).resolves.toEqual([])
    getSources.mockResolvedValue([source('Notes')])
    await expect(readMeetingWindowOcr({ atMs: 1, title: 'Zoom Meeting' })).resolves.toEqual([])
    getSources.mockResolvedValue([source('Zoom Meeting', frame(320, 180, true))])
    await expect(readMeetingWindowOcr({ atMs: 1, title: 'Zoom Meeting' })).resolves.toEqual([])
    getSources.mockResolvedValue([source('Zoom Meeting', frame(8, 8))])
    await expect(readMeetingWindowOcr({ atMs: 1, title: 'Zoom Meeting' })).resolves.toEqual([])
    getSources.mockRejectedValue(new Error('capture failed'))
    await expect(readMeetingWindowOcr({ atMs: 1, title: 'Zoom Meeting' })).resolves.toEqual([])
    getSources.mockResolvedValue([
      source('Zoom Meeting', {
        isEmpty: () => false,
        getSize: () => ({ width: 320, height: 180 }),
        toJPEG: () => {
          throw new Error('encode failed')
        }
      })
    ])
    await expect(readMeetingWindowOcr({ atMs: 1, title: 'Zoom Meeting' })).resolves.toEqual([])
  })

  it('reads one granted window and drops chrome, empty text, and a hung capture', async () => {
    const seen: string[] = []
    getSources.mockResolvedValue([
      source('Notes - Zoom Meeting notes', frame()),
      source('Zoom Meeting', frame())
    ])
    screenOcr.readLines = async (image) => {
      seen.push(image)
      return {
        width: 320,
        height: 180,
        lines: [{ text: `${SAM}: The Windows build is ready now.`, x: 0, y: 150, w: 200, h: 12 }]
      }
    }
    const named = await readMeetingWindowOcr({ atMs: 4_500, title: 'Zoom Meeting' })
    expect(named.map((item) => item.name)).toEqual([SAM])
    expect(seen).toHaveLength(1)
    expect(seen[0]).not.toContain('Zoom Meeting')
    expect(getSources).toHaveBeenCalledTimes(1)

    screenOcr.readLines = async () => ({
      width: 320,
      height: 180,
      lines: [{ text: 'prefers reduced motion: leave the animation on', x: 0, y: 160, w: 40, h: 12 }]
    })
    await expect(readMeetingWindowOcr({ atMs: 2, title: 'Zoom Meeting' })).resolves.toEqual([])
    screenOcr.readLines = async () => null
    await expect(readMeetingWindowOcr({ atMs: 2, title: 'Zoom Meeting' })).resolves.toEqual([])
    screenOcr.readLines = async () => ({ width: 320, height: 180, lines: [] })
    await expect(readMeetingWindowOcr({ atMs: 2, title: 'Zoom Meeting' })).resolves.toEqual([])
    screenOcr.readLines = async () => {
      throw new Error('ocr down')
    }
    await expect(readMeetingWindowOcr({ atMs: 2, title: 'Zoom Meeting' })).resolves.toEqual([])

    vi.useFakeTimers()
    getSources.mockReturnValue(new Promise(() => undefined))
    const hung = readMeetingWindowOcr({ atMs: 3, title: 'Zoom Meeting' })
    await vi.advanceTimersByTimeAsync(2_500)
    await expect(hung).resolves.toEqual([])
    let rejectLate: (error: Error) => void = () => undefined
    getSources.mockReturnValue(
      new Promise((_resolve, reject) => {
        rejectLate = reject
      })
    )
    const late = readMeetingWindowOcr({ atMs: 4, title: 'Zoom Meeting' })
    await vi.advanceTimersByTimeAsync(2_500)
    await expect(late).resolves.toEqual([])
    rejectLate(new Error('capture failed after the timeout'))
    await Promise.resolve()
    expect(readMeetingWindowOcr.toString()).not.toContain('vision')
    expect(readMeetingWindowOcr.toString()).not.toContain('fetch(')
    expect(readMeetingWindowOcr.toString()).toContain('readLines')
  })
})
