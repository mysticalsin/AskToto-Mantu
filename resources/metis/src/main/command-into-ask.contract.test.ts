import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BaseSettingsSchema, HOTKEY_ACTIONS } from '@shared/ipc'
import { readModuleSource } from '../test-helpers/module-source'

describe('the Métis command hotkey opens Ask', () => {
  it('is not a separate settings action, and Shift+M is registered as Ask', () => {
    const ipc = readModuleSource(__dirname, '../shared/ipc').text
    const labels = readModuleSource(__dirname, '../renderer/src/lib/shortcut-labels').text
    const shortcuts = readModuleSource(__dirname, '../renderer/src/features/settings/Shortcuts').text
    const hotkeys = readModuleSource(__dirname, '../renderer/src/features/bar/useGlobalHotkeys').text
    const main = readModuleSource(__dirname, './index').text
    const alias = readModuleSource(__dirname, './ask-shortcut-alias').text

    expect(HOTKEY_ACTIONS).not.toContain('metis-command')
    expect(ipc).not.toMatch(/^\s*\|\s*'metis-command'/m)
    expect(ipc).not.toContain("'metis-command':")
    expect(labels).not.toContain('Summon Métis command')
    expect(labels).not.toContain("'metis-command'")
    expect(shortcuts).not.toContain("'metis-command'")
    expect(hotkeys).not.toContain('metis-command')
    expect(hotkeys).not.toContain('setCommandMicPanelOpen')
    expect(hotkeys).toContain("a === 'ask'")
    expect(hotkeys).toContain('setFocusSignal')
    expect(main).not.toContain("sendHotkey('metis-command')")
    expect(main).toContain('bindAskAlias(')
    expect(main).toContain("from './ask-shortcut-alias'")
    expect(alias).toContain("export const ASK_FROM_COMMAND_ACCELERATOR = 'CommandOrControl+Shift+M'")
    expect(alias).not.toMatch(/\bimport\s*\(/)
    expect(alias).not.toMatch(/\bfetch\s*\(|\bnet\.|ipcMain/)
  })

  it('does not mount the command speech panel, and keeps voice confirmations', () => {
    const bar = readModuleSource(__dirname, '../renderer/src/features/bar/BarContainer').text
    const app = readModuleSource(__dirname, '../renderer/src/App').text
    const policy = readModuleSource(__dirname, '../shared/voice/voice-action-policy').text
    const voice = readModuleSource(__dirname, './voice/voice-actions-runtime').text
    const dictation = readModuleSource(__dirname, './features/dictation/dictation-runtime').text
    const dock = readModuleSource(__dirname, '../renderer/src/lib/right-edge-dismissal-lock').text

    expect(bar).not.toContain('CommandSpeechPanel')
    expect(bar).not.toContain('commandMicPanelOpen')
    expect(app).not.toContain('commandMicPanelOpen')
    expect(app).not.toContain('CommandSpeechPanel')
    // The panel turn source stays. The comment must not describe the removed panel, and the head's
    // wake wording stays: untrusted audio, not an on-device wake word.
    expect(policy).not.toContain('command panel')
    expect(policy).toContain('explicit trusted start')
    expect(policy).toContain('`wake` is untrusted')
    expect(policy).not.toContain('wake word')
    expect(bar).toContain("export { commandSpeechPanelView } from '../../components/command-speech-panel-model'")
    expect(bar).toContain('VoiceActionsLayer')
    expect(bar).toContain('<CommandProposalHost')
    expect(voice).toContain('export function createVoiceActionsRuntime')
    expect(dictation).toContain('export function createDictationRuntime')
    expect(dock).not.toContain('metis-command')
    expect(() => readModuleSource(__dirname, '../renderer/src/components/CommandSpeechPanel')).toThrow(
      /did not resolve/
    )
  })

  it('documents the retired chord as Ask, with no Settings row', () => {
    const readme = readFileSync(join(__dirname, '../../README.md'), 'utf8').replace(/\r\n/g, '\n')
    const lines = readme.split('\n')
    const chord = lines.find((line) => line.includes('⌘⇧M'))
    expect(chord).toContain('Ask')
    expect(chord).not.toContain('Summon Métis command')
    expect(chord).toContain('Ctrl+Shift+M')
    const heading = lines.findIndex((line) => line === '## Hotkeys (global)')
    const next = lines.findIndex((line, index) => index > heading && line.startsWith('## '))
    expect(heading).toBeGreaterThanOrEqual(0)
    expect(next).toBeGreaterThan(heading)
    const paragraph = lines
      .slice(heading + 1, next)
      .filter((line) => line.trim().length > 0 && !line.startsWith('|'))
      .join('\n')
    expect(paragraph).not.toContain('every one can be rebound')
    expect(paragraph).toContain('⌘⇧M')
    expect(paragraph).toContain('opens Ask')
    expect(paragraph).toContain('is not in `DEFAULT_SHORTCUTS`')
    expect(paragraph).toContain('has no Settings row')
    expect(paragraph).toContain('can be rebound in Settings')
    for (const line of [chord ?? '', ...paragraph.split('\n')]) {
      expect(line.length).toBeLessThanOrEqual(120)
    }
  })

  it('drops the command speech panel from the listen code map and does not restore spoken replies', () => {
    const spec = readFileSync(join(__dirname, '../../specs/listen/spec.md'), 'utf8')
    expect(spec).not.toContain('CommandSpeechPanel')
    expect(spec).not.toContain('spoken-replies')
    expect(spec).not.toMatch(/^<{7} /m)
  })

  it('drops a stored command shortcut and keeps every other shortcut, including an empty one', () => {
    const parsed = BaseSettingsSchema.shape.shortcuts.parse({
      ask: 'CommandOrControl+Shift+Return',
      'metis-command': 'Alt+Shift+9',
      capture: '',
      'metis-command-extra': 'Alt+Shift+8'
    })

    expect(parsed).toEqual({
      ask: 'CommandOrControl+Shift+Return',
      capture: '',
      'metis-command-extra': 'Alt+Shift+8'
    })
    expect(parsed).not.toHaveProperty('metis-command')
    expect(BaseSettingsSchema.shape.shortcuts.parse(undefined)).toEqual({})
    expect(BaseSettingsSchema.shape.shortcuts.parse({})).toEqual({})
  })
})
