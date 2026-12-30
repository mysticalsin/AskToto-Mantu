import { describe, it, expect, afterEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const electronMock = vi.hoisted(() => ({
  windows: [] as unknown[],
  showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] as string[] })),
  focus: vi.fn()
}))

vi.mock('electron', () => ({
  app: { focus: electronMock.focus },
  BrowserWindow: { getAllWindows: () => electronMock.windows },
  dialog: { showOpenDialog: electronMock.showOpenDialog }
}))

import type { BrowserWindow } from 'electron'
import { windowPolicy } from '@shared/window-layering'
import {
  humanizeFilename,
  AUDIO_EXTENSIONS,
  audioPickerDialogOptions,
  presentOpenDialogOverOverlay,
  offerAudioPaths,
  consumePickedAudio,
  MAX_SOURCE_BYTES
} from './import-audio'
import { IMPORT_NOT_MEDIA } from './import-magic'

function writeId3(path: string, body = 'audio'): void {
  writeFileSync(path, Buffer.concat([Buffer.from('ID3'), Buffer.from(body)]))
}

describe('audio picker options', () => {
  it('asks the native dialog for several files at once with a Windows-visible title', () => {
    const opts = audioPickerDialogOptions()
    expect(opts.title).toBe('Import meetings')
    expect(opts.message).toBe('Choose audio or video recordings to import')
    expect(opts.properties).toEqual(expect.arrayContaining(['openFile', 'multiSelections']))
  })
})

describe('offerAudioPaths', () => {
  let dir: string

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  it('N readable files produce N tokens and never return a path', () => {
    dir = mkdtempSync(join(tmpdir(), 'metis-import-pick-'))
    const a = join(dir, 'standup.m4a')
    const b = join(dir, 'review.wav')
    writeId3(a)
    writeId3(b)
    const picked = offerAudioPaths([a, b])
    expect(picked.files).toHaveLength(2)
    expect(picked.token).toBe(picked.files![0].token)
    expect(JSON.stringify(picked)).not.toContain(dir)
    expect(consumePickedAudio(picked.files![0].token).name).toBe('standup.m4a')
    expect(consumePickedAudio(picked.files![1].token).name).toBe('review.wav')
  })

  it('skips a folder and still stages the rest, and names the 500 MB per-file cap', () => {
    dir = mkdtempSync(join(tmpdir(), 'metis-import-big-'))
    const ok = join(dir, 'ok.mp3')
    const folder = join(dir, 'not-a-file')
    writeId3(ok)
    mkdirSync(folder)
    const picked = offerAudioPaths([ok, folder])
    expect(picked.files).toHaveLength(1)
    expect(picked.files![0].name).toBe('ok.mp3')
    expect(picked.skipped).toEqual([
      expect.objectContaining({ name: 'not-a-file', error: expect.stringMatching(/not a folder/) })
    ])
    expect(MAX_SOURCE_BYTES).toBe(500 * 1024 * 1024)
    expect(readFileSync(join(__dirname, 'import-audio.ts'), 'utf8')).toMatch(
      /That file is larger than 500 MB\. Choose a smaller recording/
    )
  })
})

describe('a picked file that is no recording', () => {
  it('is left out at the pick with that reason, and the good one is still staged', () => {
    const dir = mkdtempSync(join(tmpdir(), 'metis-import-wrong-'))
    try {
      const good = join(dir, 'standup.wav')
      const wrong = join(dir, 'wrong.wav')
      writeId3(good)
      writeFileSync(wrong, 'just some text')
      const picked = offerAudioPaths([wrong, good])
      expect(picked.files?.map((file) => file.name)).toEqual(['standup.wav'])
      expect(picked.skipped).toEqual([{ name: 'wrong.wav', error: IMPORT_NOT_MEDIA }])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('AUDIO_EXTENSIONS picker filter', () => {
  it("includes macOS/OBS recorder containers (mov/m4v/mkv) — QuickTime's default output was invisible in the picker before 2026-08-04", () => {
    for (const ext of ['mov', 'm4v', 'mkv', 'mp4', 'mp3', 'm4a', 'wav']) {
      expect(AUDIO_EXTENSIONS).toContain(ext)
    }
  })

  it('accepts broad audio and video-with-audio formats (Voice Memos caf, oga, alac, ac3, avi, ts, wv, dss)', () => {
    for (const ext of [
      'caf',
      'oga',
      'm4b',
      'alac',
      'aifc',
      'spx',
      'ac3',
      'eac3',
      'dts',
      'mka',
      'avi',
      'ts',
      'wv',
      'ape',
      'au',
      'dss',
      'mxf'
    ]) {
      expect(AUDIO_EXTENSIONS).toContain(ext)
    }
  })
})

describe('humanizeFilename', () => {
  it('strips the extension and humanizes dashes/underscores', () => {
    expect(humanizeFilename('q3-budget_review.wav')).toBe('Q3 Budget Review')
  })

  it('collapses repeated separators and surrounding whitespace', () => {
    expect(humanizeFilename('  weekly__sync--notes.mp3 ')).toBe('Weekly Sync Notes')
  })

  it('preserves further capitalization (e.g. an acronym) while capitalizing the first letter', () => {
    expect(humanizeFilename('NASA-briefing.m4a')).toBe('NASA Briefing')
  })

  it('falls back to a generic title for an empty or separators-only name', () => {
    expect(humanizeFilename('____.wav')).toBe('Imported audio')
    expect(humanizeFilename('.wav')).toBe('Imported audio')
  })

  it('handles a filename with no extension', () => {
    expect(humanizeFilename('standup-notes')).toBe('Standup Notes')
  })
})

describe('presentOpenDialogOverOverlay layering restoration', () => {
  afterEach(() => {
    electronMock.windows = []
    electronMock.showOpenDialog.mockClear()
    electronMock.focus.mockClear()
  })

  it('restores each always-on-top window with its distinct layering policy and relativeLevel', async () => {
    const makeWin = (opts: { title: string; url: string; top: boolean }) => ({
      isAlwaysOnTop: () => opts.top,
      setAlwaysOnTop: vi.fn(),
      isDestroyed: () => false,
      isVisible: () => true,
      isMinimized: () => false,
      getBounds: () => ({ x: 0, y: 0, width: 880, height: 600 }),
      getTitle: () => opts.title,
      webContents: { getURL: () => opts.url },
      blur: vi.fn()
    })
    const overlay = makeWin({ title: 'Métis', url: 'file:///app/index.html', top: true })
    const coach = makeWin({ title: 'Métis Coach', url: 'file:///app/coach.html', top: true })
    const confirm = makeWin({ title: 'Métis confirm', url: 'file:///app/confirm-window.html', top: true })
    const hud = makeWin({ title: 'Métis', url: 'file:///app/dictation-hud.html', top: true })
    const helper = makeWin({ title: 'Métis', url: 'file:///app/permission-helper.html', top: true })
    const dashboard = makeWin({ title: 'Mantu Intelligence', url: 'file:///app/intelligence.html', top: false })
    electronMock.windows = [overlay, coach, confirm, hud, helper, dashboard]

    await presentOpenDialogOverOverlay(overlay as unknown as BrowserWindow, audioPickerDialogOptions(), 'darwin')

    expect(overlay.setAlwaysOnTop.mock.calls).toEqual([[false], [true, 'screen-saver']])
    expect(coach.setAlwaysOnTop.mock.calls).toEqual([
      [false],
      [true, 'screen-saver', windowPolicy('coach').relativeLevel]
    ])
    expect(confirm.setAlwaysOnTop.mock.calls).toEqual([
      [false],
      [true, 'screen-saver', windowPolicy('connector-confirm').relativeLevel]
    ])
    expect(hud.setAlwaysOnTop.mock.calls).toEqual([
      [false],
      [true, 'screen-saver', windowPolicy('dictation-hud').relativeLevel]
    ])
    expect(helper.setAlwaysOnTop.mock.calls).toEqual([[false], [true, 'floating']])
    expect(dashboard.setAlwaysOnTop).not.toHaveBeenCalled()
  })
})
