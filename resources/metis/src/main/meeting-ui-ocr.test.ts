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
  delete process.env.METIS_TEAMS_RING_OCR_OFF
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
    getSources.mockResolvedValue([source('Notes - Zoom Meeting notes', frame()), source('Zoom Meeting', frame())])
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

type Rgb = readonly [number, number, number]

const INDIGO: Rgb = [0x5b, 0x5f, 0xc7]
const LIGHT_INDIGO: Rgb = [0x7f, 0x85, 0xf5]
const GREY: Rgb = [0x48, 0x46, 0x44]

function bgraThumb(
  paint: (rect: (x: number, y: number, w: number, h: number, rgb: Rgb) => void) => void,
  width = 640,
  height = 360
) {
  const buf = Buffer.alloc(width * height * 4)
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = 0x24
    buf[i + 1] = 0x20
    buf[i + 2] = 0x20
    buf[i + 3] = 0xff
  }
  const rect = (x: number, y: number, w: number, h: number, [r, g, b]: Rgb): void => {
    for (let py = y; py < y + h; py += 1) {
      for (let px = x; px < x + w; px += 1) {
        if (px < 0 || px >= width || py < 0 || py >= height) continue
        const idx = (py * width + px) * 4
        buf[idx] = b
        buf[idx + 1] = g
        buf[idx + 2] = r
        buf[idx + 3] = 0xff
      }
    }
  }
  paint(rect)
  return {
    isEmpty: () => false,
    getSize: () => ({ width, height }),
    toJPEG: (quality: number) => Buffer.from(`frame-${quality}`),
    toBitmap: vi.fn(() => buf)
  }
}

function paintTileRing(
  rect: (x: number, y: number, w: number, h: number, rgb: Rgb) => void,
  x: number,
  y: number,
  w: number,
  h: number,
  rgb: Rgb
): void {
  rect(x, y, w, 3, rgb)
  rect(x, y + h - 3, w, 3, rgb)
  rect(x, y, 3, h, rgb)
  rect(x + w - 3, y, 3, h, rgb)
}

describe('Teams speaking-ring and participant-icon fusion in readMeetingWindowOcr', () => {
  it('returns a tile observation for a single #5B5FC7 speaking ring around Alice Martin with no captions', async () => {
    const thumb = bgraThumb((rect) => {
      paintTileRing(rect, 24, 40, 260, 200, INDIGO)
      paintTileRing(rect, 310, 40, 260, 200, GREY)
    })
    getSources.mockResolvedValue([source('Teams Meeting', thumb)])
    screenOcr.readLines = async () => ({
      width: 640,
      height: 360,
      lines: [
        { text: 'Alice Martin', x: 36, y: 214, w: 96, h: 16 },
        { text: 'Bob Chen', x: 322, y: 214, w: 80, h: 16 }
      ]
    })
    await expect(readMeetingWindowOcr({ atMs: 7_100, title: 'Teams Meeting' })).resolves.toEqual([
      { atMs: 7_100, kind: 'tile', name: 'Alice Martin' }
    ])
  })

  it('returns a tile observation for a single participant-list speaker icon beside Clara Diaz', async () => {
    const thumb = bgraThumb((rect) => {
      rect(530, 122, 4, 4, INDIGO)
    })
    getSources.mockResolvedValue([source('Teams Meeting', thumb)])
    screenOcr.readLines = async () => ({
      width: 640,
      height: 360,
      lines: [{ text: 'Clara Diaz', x: 430, y: 120, w: 88, h: 16 }]
    })
    await expect(readMeetingWindowOcr({ atMs: 7_200, title: 'Teams Meeting' })).resolves.toEqual([
      { atMs: 7_200, kind: 'tile', name: 'Clara Diaz' }
    ])
  })

  it('emits zero tile observations on two simultaneous speaking rings while still returning captions', async () => {
    const thumb = bgraThumb((rect) => {
      paintTileRing(rect, 24, 40, 260, 200, LIGHT_INDIGO)
      paintTileRing(rect, 310, 40, 260, 200, LIGHT_INDIGO)
    })
    getSources.mockResolvedValue([source('Teams Meeting', thumb)])
    screenOcr.readLines = async () => ({
      width: 640,
      height: 360,
      lines: [
        { text: 'Alice Martin', x: 36, y: 214, w: 96, h: 16 },
        { text: 'Bob Chen', x: 322, y: 214, w: 80, h: 16 }
      ]
    })
    await expect(readMeetingWindowOcr({ atMs: 7_300, title: 'Teams Meeting' })).resolves.toEqual([])

    screenOcr.readLines = async () => ({
      width: 640,
      height: 360,
      lines: [
        { text: 'Alice Martin', x: 36, y: 214, w: 96, h: 16 },
        { text: 'Bob Chen', x: 322, y: 214, w: 80, h: 16 },
        { text: `${SAM}: Let us check the schedule.`, x: 40, y: 310, w: 280, h: 16 }
      ]
    })
    await expect(readMeetingWindowOcr({ atMs: 7_400, title: 'Teams Meeting' })).resolves.toEqual([
      { atMs: 7_400, kind: 'caption', name: SAM, text: 'Let us check the schedule.' }
    ])
  })

  it('does not call thumb.toBitmap() when METIS_TEAMS_RING_OCR_OFF=1 and still returns captions', async () => {
    const thumb = bgraThumb((rect) => {
      paintTileRing(rect, 24, 40, 260, 200, INDIGO)
    })
    getSources.mockResolvedValue([source('Teams Meeting', thumb)])
    screenOcr.readLines = async () => ({
      width: 640,
      height: 360,
      lines: [
        { text: 'Alice Martin', x: 36, y: 214, w: 96, h: 16 },
        { text: `${SAM}: Captions still flow.`, x: 40, y: 310, w: 260, h: 16 }
      ]
    })
    process.env.METIS_TEAMS_RING_OCR_OFF = '1'
    await expect(readMeetingWindowOcr({ atMs: 7_500, title: 'Teams Meeting' })).resolves.toEqual([
      { atMs: 7_500, kind: 'caption', name: SAM, text: 'Captions still flow.' }
    ])
    expect(thumb.toBitmap).not.toHaveBeenCalled()

    delete process.env.METIS_TEAMS_RING_OCR_OFF
    await expect(readMeetingWindowOcr({ atMs: 7_600, title: 'Teams Meeting' })).resolves.toEqual([
      { atMs: 7_600, kind: 'caption', name: SAM, text: 'Captions still flow.' },
      { atMs: 7_600, kind: 'tile', name: 'Alice Martin' }
    ])
    expect(thumb.toBitmap).toHaveBeenCalledTimes(1)
  })
})
