import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { VoiceChordToken } from '@shared/voice-actions-settings'
import type { ChordRecorderPlatform } from '@shared/voice/chord-recorder'
import { readModuleSource } from '../../../../test-helpers/module-source'
import { HoldChordRecorder } from './HoldChordRecorder'

type RecorderProps = ComponentProps<typeof HoldChordRecorder>

function markup(over: Partial<RecorderProps> = {}): string {
  const props: RecorderProps = {
    tokens: ['rightCommand'],
    defaultTokens: ['rightCommand'],
    platform: 'darwin',
    onCommit: () => undefined,
    ...over
  }
  return renderToStaticMarkup(createElement(HoldChordRecorder, props))
}

/** The idle row that holds the chips and the Change control, through its closing tag. */
function shortcutLine(html: string): string {
  const open = html.match(/<div\b[^>]*data-shortcut-line="controls"[^>]*>/)
  expect(open, 'shortcut line').not.toBeNull()
  const start = html.indexOf(open![0])
  const end = html.indexOf('</div>', start)
  return html.slice(start, end)
}

function expectFullShortcut(html: string, chips: readonly string[]): void {
  const line = shortcutLine(html)
  expect(line).toMatch(/\bflex-nowrap\b/)
  expect(line).toContain('whitespace-nowrap')
  expect(line).toContain('overflow-x-auto')
  expect(line).not.toContain('overflow-hidden')
  expect(line).not.toContain('flex-wrap')
  expect(line).not.toMatch(/\btruncate\b/)
  expect(line).not.toMatch(/text-overflow|ellipsis/)
  const changeAt = line.indexOf('>Change</button>')
  expect(changeAt).toBeGreaterThan(-1)
  for (const chip of chips) {
    const at = line.indexOf(chip)
    expect(at).toBeGreaterThan(-1)
    expect(at).toBeLessThan(changeAt)
  }
  expect(line).not.toMatch(/Change…|Change\.\.\./)
}

describe('Speech shortcut row', () => {
  it('renders the whole shortcut and Change on one line', () => {
    const mac = markup()
    expect(mac).toContain('>Speech to text</div>')
    expect(mac).not.toContain('Hold to talk')
    expect(mac).toContain('>Change</button>')
    expect(mac).not.toMatch(/Change…|Change\.\.\./)
    expectFullShortcut(mac, ['Right ⌘'])
    expect(mac).toContain('Change speech to text shortcut, now Right Command')
  })

  it('shows every key of a multi-key shortcut on macOS and Windows', () => {
    const mac: VoiceChordToken[] = ['leftControl', 'fn']
    expectFullShortcut(markup({ tokens: mac, defaultTokens: mac, label: 'Dictation' }), ['Left ⌃', 'Fn'])
    expect(markup({ tokens: mac, defaultTokens: mac, label: 'Dictation' })).toContain(
      'Change dictation shortcut, now Left Control and Fn'
    )
    const win: VoiceChordToken[] = ['leftControl', 'leftAlt', 'leftShift', 'fn']
    const platform: ChordRecorderPlatform = 'win32'
    expectFullShortcut(markup({ tokens: win, defaultTokens: win, platform }), [
      'Left Ctrl',
      'Left Alt',
      'Left Shift',
      'Fn'
    ])
  })

  it('keeps Restore default on that same line when the shortcut is not the default', () => {
    const line = shortcutLine(
      markup({ tokens: ['leftAlt'], defaultTokens: ['rightCommand'], platform: 'darwin' })
    )
    expect(line).toContain('Left ⌥')
    expect(line).toContain('>Change</button>')
    expect(line).toContain('Restore default')
    expect(line).not.toMatch(/Change…|Change\.\.\./)
  })

  it('shows Change on that line when no keys are set yet', () => {
    const line = shortcutLine(markup({ tokens: [], defaultTokens: ['rightCommand'] }))
    expect(line).toContain('>Change</button>')
    expect(line).not.toMatch(/Change…|Change\.\.\./)
    expect(line).toContain('Restore default')
  })

  it('still shows the full shortcut when the control is disabled', () => {
    const html = markup({
      disabled: true,
      tokens: ['rightControl'],
      defaultTokens: ['rightControl'],
      platform: 'win32'
    })
    expectFullShortcut(html, ['Right Ctrl'])
    expect(html).toMatch(/<button\b[^>]*disabled[^>]*>Change<\/button>/)
  })

  it('does not pin the recording field to a width that clips the shortcut', () => {
    const { text } = readModuleSource(__dirname, './HoldChordRecorder')
    expect(text).not.toContain('w-[168px]')
    expect(text).not.toContain('Change…')
    expect(text).toContain('data-shortcut-line="controls"')
    expect(text).toContain('overflow-x-auto')
  })
})
