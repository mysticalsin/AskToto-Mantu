import { describe, expect, it } from 'vitest'
import { DICTATION_HUD_IPC } from '@shared/dictation-hud'
import { readModuleSource } from '../../../test-helpers/module-source'

const strip = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
const code = (spec: string): string => strip(readModuleSource(__dirname, spec).text)

const CAPTURE_MODULES = [
  './capture-host',
  './pcm-turn',
  './refine',
  './term-source',
  './hud-geometry',
  './standalone-wiring',
  '../../windows/dictation-hud-window',
  '../../ipc/dictation-hud-ipc'
]

describe('standalone dictation capture is independent of meetings, Listen, the coach and the brain', () => {
  it('no module of it imports or names a meeting, transcript, brain, coach, speaker or live-session module', () => {
    for (const spec of CAPTURE_MODULES) {
      const text = code(spec)
      expect(text, spec).not.toMatch(/from '[^']*(meetings?|transcripts|brain|coach|speaker|live-|listening-state|recall|history)[^']*'/)
      expect(text, spec).not.toMatch(/reserveMeeting|releaseMeeting|hardStopMeetingCapture|startInputSession|inputSessionAuthority|commandMicActivation/)
    }
  })

  it("a dictation's audio never reaches the disk or a network", () => {
    for (const spec of CAPTURE_MODULES) {
      const text = code(spec)
      expect(text, spec).not.toMatch(/from 'node:fs|from 'fs'|writeFile|appendFile|createWriteStream/)
      expect(text, spec).not.toMatch(/\bfetch\(|net\.request|XMLHttpRequest|WebSocket/)
    }
  })

  it('the host never imports Electron: everything it touches is injected', () => {
    for (const spec of ['./capture-host', './pcm-turn', './refine', './term-source', './hud-geometry']) {
      expect(code(spec), spec).not.toMatch(/from 'electron'/)
    }
  })

  it('the dictation feature does not open a microphone itself: only the host does, through the HUD', () => {
    expect(code('./capture-host')).not.toMatch(/getUserMedia|AudioContext/)
  })

  it('standalone wiring asks the recognizer for the dictation lane and a French hint', () => {
    const text = code('./standalone-wiring')
    expect(text).toMatch(/priority:\s*'dictation'/)
    expect(text).toMatch(/resolveFrenchLanguageHint/)
    expect(text).not.toMatch(/console\.|mainLog\.info|mainLog\.debug/)
  })

  it('pre-decode stays off disk, off the network and out of Electron', () => {
    const text = code('./pre-decode')
    expect(text).not.toMatch(/from 'node:fs|from 'fs'|writeFile|appendFile|fetch\(|net\.request/)
    expect(text).not.toMatch(/from 'electron'/)
    expect(text).not.toMatch(/\bimport\s*\(/)
  })
})

describe('the dictation HUD window never steals focus, a click or the screen capture', () => {
  const win = code('../../windows/dictation-hud-window')

  it('is hidden, unfocusable and click-through, and only ever shows with showInactive', () => {
    expect(win).toMatch(/hudWindowSpec\(platform\)/)
    expect(win).toMatch(/setIgnoreMouseEvents\(true\)/)
    expect(win).toMatch(/setFocusable\(false\)/)
    expect(win).toMatch(/showInactive\(\)/)
    expect(win).not.toMatch(/\.show\(\s*\)/)
    expect(win).not.toMatch(/\.focus\(|moveTop\(|app\.focus\(|webContents\.focus\(/)
  })

  it('is content-protected unconditionally and sandboxed with a minimal preload', () => {
    expect(win).toMatch(/setContentProtection\(true\)/)
    expect(win).toMatch(/sandbox:\s*true/)
    expect(win).toMatch(/contextIsolation:\s*true/)
    expect(win).toMatch(/nodeIntegration:\s*false/)
    expect(win).toMatch(/setWindowOpenHandler\(\(\) => \(\{ action: 'deny' \}\)\)/)
    expect(win).toMatch(/will-navigate/)
  })

  it('grants the microphone to this window alone, only for audio, only while a dictation wants it', () => {
    expect(win).toMatch(/contents === win\?\.webContents/)
    expect(win).toMatch(/permission === 'media'/)
    expect(win).toMatch(/opts\.micWanted\(\)/)
    expect(win).toMatch(/every\(\(t\) => t === 'audio'\)/)
  })

  it('accepts events only from its own top frame, and validates each with the schema', () => {
    expect(win).toMatch(/event\.sender === current\.webContents/)
    expect(win).toMatch(/frame === current\.webContents\.mainFrame/)
    expect(win).toMatch(/registerDictationHudIpc\(\{ trusted, onEvent \}\)/)
    const ipc = code('../../ipc/dictation-hud-ipc')
    expect(ipc).toMatch(/if \(!deps\.trusted\(event\)\) return/)
    expect(ipc).toMatch(/DictationHudEventSchema\.safeParse\(payload\)/)
  })
})

describe('the HUD preload reaches exactly two channels', () => {
  const preload = readModuleSource(__dirname, '../../../preload/dictation-hud').text
  it('uses the channel names of the shared contract and nothing else', () => {
    expect(preload).toContain(`'${DICTATION_HUD_IPC.command}'`)
    expect(preload).toContain(`'${DICTATION_HUD_IPC.event}'`)
    expect(preload).not.toMatch(/ipcRenderer\.(invoke|sendSync|sendTo)\(/)
    expect(preload).not.toMatch(/from '\.\.\/shared/)
  })
})

describe('the HUD keeps recording off the main window', () => {
  it('its page never touches the main window, the toto bridge or storage', () => {
    for (const spec of ['../../../renderer/src/dictation-hud/main', '../../../renderer/src/dictation-hud/capture']) {
      const text = code(spec)
      expect(text, spec).not.toMatch(/window\.toto|localStorage|indexedDB|sessionStorage|fetch\(/)
    }
  })
})
