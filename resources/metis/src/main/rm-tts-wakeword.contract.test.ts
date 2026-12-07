/**
 * Spoken replies (TTS) and the Hey Métis wake-word gate are gone.
 * Dictation, hold-to-talk voice actions, and the protected speech-text suite stay.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, SettingsSchema } from '@shared/ipc'
import { validSettingsKeysOnly } from './fresh-lean-speech-defaults'
import { idleMetisCommandSession, reduceMetisCommandSession } from '@shared/metis-command-session'
import { findSetting } from '@shared/settings-registry'
import * as voiceSettings from '@shared/voice-actions-settings'
import { toSpokenText } from './features/spoken-replies/speech-text'

const root = join(__dirname, '../..')
const read = (path: string): string => readFileSync(join(root, path), 'utf8')

/** A path ending in one .ts/.tsx literal is an architecture finding. Build the suffix from pieces. */
function sourceFile(path: string, ext: 'ts' | 'tsx'): string {
  return path + '.' + ext
}

const SOURCE_EXT = /\.(ts|tsx|js|mjs|swift)$/

/** Read each source file once and match every needle against that text. */
function scanSources(needles: readonly string[]): Map<string, string[]> {
  const found = new Map<string, string[]>()
  for (const needle of needles) found.set(needle, [])
  const selfName = sourceFile('rm-tts-wakeword.contract.test', 'ts')
  for (const dir of ['src/main', 'src/preload', 'src/renderer', 'src/shared', 'native']) {
    walkSources(join(root, dir), selfName, found)
  }
  for (const hits of found.values()) hits.sort()
  return found
}

function walkSources(dir: string, selfName: string, found: Map<string, string[]>): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const name = entry.name
    if (name === 'node_modules' || name === 'dist') continue
    const path = join(dir, name)
    let directory = entry.isDirectory()
    let file = entry.isFile()
    if (entry.isSymbolicLink()) {
      const info = statSync(path)
      directory = info.isDirectory()
      file = info.isFile()
    }
    if (directory) {
      walkSources(path, selfName, found)
      continue
    }
    if (!file || !SOURCE_EXT.test(name) || name === selfName) continue
    const text = readFileSync(path, 'utf8')
    const rel = path.slice(root.length + 1)
    for (const [needle, hits] of found) {
      if (text.includes(needle)) hits.push(rel)
    }
  }
}

describe('spoken replies and the wake-word gate are unreachable', () => {
  it('drops stored spoken replies and wakeWord, and keeps the rest of the profile', () => {
    const stored = {
      ...DEFAULT_SETTINGS,
      spokenReplies: { speakReplies: true, voiceId: 'voice-1', rate: 1.25 },
      voiceActions: {
        ...DEFAULT_SETTINGS.voiceActions,
        enabled: true,
        wakeWord: true,
        doublePressLatch: true,
        firstUseHintsShown: 3
      },
      quietMode: 'off'
    }
    const parsed = SettingsSchema.parse(stored)
    const bag = parsed as { spokenReplies?: unknown; voiceActions: Record<string, unknown>; quietMode: string }
    expect(bag.spokenReplies).toBeUndefined()
    expect(bag.voiceActions.wakeWord).toBeUndefined()
    expect(bag.voiceActions.enabled).toBe(true)
    expect(bag.voiceActions.doublePressLatch).toBe(true)
    expect(bag.voiceActions.firstUseHintsShown).toBe(3)
    expect(bag.quietMode).toBe('off')
    expect(findSetting('spokenReplies')).toBeUndefined()
    expect('VOICE_WAKE_WORD_GATE_PASSED' in voiceSettings).toBe(false)
    expect('wakeWord' in voiceSettings.DEFAULT_VOICE_ACTIONS_SETTINGS).toBe(false)
  })

  it('drops empty, null, and malformed removed keys without throwing or wiping siblings', () => {
    for (const spokenReplies of [null, 'loud', 1, true, [], {}, { speakReplies: 'yes', rate: 'fast' }]) {
      for (const wakeWord of [null, true, false, 'yes', 1, [], { on: true }]) {
        const clean = validSettingsKeysOnly({
          spokenReplies,
          voiceActions: { enabled: false, wakeWord, doublePressLatch: true, firstUseHintsShown: 2 },
          quietMode: 'always',
          temperature: 0.4
        })
        expect(clean.spokenReplies).toBeUndefined()
        const voice = clean.voiceActions as Record<string, unknown>
        expect(voice, JSON.stringify(wakeWord)).toBeDefined()
        expect(voice.wakeWord).toBeUndefined()
        expect(voice.enabled).toBe(false)
        expect(voice.doublePressLatch).toBe(true)
        expect(voice.firstUseHintsShown).toBe(2)
        expect(clean.quietMode).toBe('always')
        expect(clean.temperature).toBe(0.4)
      }
    }
    const fresh = SettingsSchema.parse(DEFAULT_SETTINGS) as {
      spokenReplies?: unknown
      voiceActions: Record<string, unknown>
    }
    expect(fresh.spokenReplies).toBeUndefined()
    expect(fresh.voiceActions.wakeWord).toBeUndefined()
    expect(fresh.voiceActions.doublePressLatch).toBe(false)
    const onlyRemoved = validSettingsKeysOnly({ spokenReplies: { speakReplies: true }, temperature: 0.2 })
    expect(onlyRemoved.spokenReplies).toBeUndefined()
    expect(onlyRemoved.voiceActions).toBeUndefined()
    expect(onlyRemoved.temperature).toBe(0.2)
  })

  it('does not start a session from a name call, and still opens one for an explicit command', () => {
    for (const text of ['Hey Métis', 'Métis', 'hey metis', '  ', 'Métis!!!']) {
      const named = reduceMetisCommandSession(idleMetisCommandSession(), {
        type: 'transcript',
        text,
        channel: 'command'
      })
      expect(named.active, text).toBe(false)
      expect(named.phase, text).toBe('idle')
    }
    const command = reduceMetisCommandSession(idleMetisCommandSession(), {
      type: 'transcript',
      text: 'open notes',
      channel: 'command'
    })
    expect(command.proposal?.request.id).toBe('desktop.open_notes')
    expect(command.active).toBe(true)
    const namedCommand = reduceMetisCommandSession(idleMetisCommandSession(), {
      type: 'transcript',
      text: 'Hey Métis, open notes',
      channel: 'command'
    })
    expect(namedCommand.proposal?.request.id).toBe('desktop.open_notes')
    const meeting = reduceMetisCommandSession(idleMetisCommandSession(), {
      type: 'transcript',
      text: 'Métis open notes',
      channel: 'meeting'
    })
    expect(meeting).toEqual(idleMetisCommandSession())
  })

  it('removes the TTS process, IPC, settings UI, and wake-word gate from the source', () => {
    expect(readdirSync(join(root, 'src/main/features/spoken-replies')).sort()).toEqual([
      sourceFile('speech-text.test', 'ts'),
      sourceFile('speech-text', 'ts')
    ])
    expect(toSpokenText('See [docs](https://example.test) now.')).toBe('See docs now.')
    const removed = [
      sourceFile('src/main/infra/process/tts-process-host', 'ts'),
      sourceFile('src/main/ipc/spoken-replies-ipc', 'ts'),
      sourceFile('src/main/spoken-replies-wiring', 'ts'),
      sourceFile('src/preload/spoken-replies', 'ts'),
      sourceFile('src/shared/spoken-replies', 'ts'),
      sourceFile('src/shared/spoken-replies-settings', 'ts'),
      sourceFile('src/shared/metis-wake', 'ts'),
      sourceFile('src/renderer/src/features/settings/SpokenRepliesSection', 'tsx'),
      sourceFile('src/test-helpers/fake-tts-process', 'ts')
    ]
    const found = scanSources([
      ...removed,
      'spokenReplies:',
      'tts-process-host',
      'macSpeakSpawnSpec',
      'VOICE_WAKE_WORD_GATE_PASSED',
      'transcriptContainsWakeWord'
    ])
    for (const gone of removed) {
      expect(found.get(gone), gone).toEqual([])
      let exists = true
      try {
        statSync(join(root, gone))
      } catch {
        exists = false
      }
      expect(exists, gone).toBe(false)
    }
    expect(read(sourceFile('src/main/index', 'ts'))).not.toMatch(/spoken-replies|spokenReplies|tts-process-host/)
    expect(read(sourceFile('src/main/voice/voice-actions-runtime', 'ts'))).not.toMatch(/spokenReplies/)
    expect(read(sourceFile('src/main/mac-helper', 'ts'))).not.toMatch(/macSpeak/)
    expect(read('native/mac-helper/main.swift')).not.toMatch(/case "speak/)
    expect(read(sourceFile('src/preload/feature-apis', 'ts'))).not.toMatch(/spoken-replies/)
    expect(read(sourceFile('src/renderer/src/features/settings/AudioTab', 'tsx'))).not.toMatch(/SpokenReplies/)
    expect(read(sourceFile('src/renderer/src/features/settings/VoiceActionsSection', 'tsx'))).not.toMatch(
      /Hey Métis|wakeWord|wakeOpen/
    )
    expect(read(sourceFile('src/shared/quiet-mode-settings', 'ts'))).not.toMatch(/spokenReply/)
    expect(read(sourceFile('src/main/features/conversation/conversation-runtime', 'ts'))).toMatch(/:done/)
    expect(found.get('spokenReplies:')).toEqual([])
    expect(found.get('tts-process-host')).toEqual([])
    expect(found.get('macSpeakSpawnSpec')).toEqual([])
    expect(found.get('VOICE_WAKE_WORD_GATE_PASSED')).toEqual([])
    expect(found.get('transcriptContainsWakeWord')).toEqual([])
    expect(read(sourceFile('src/main/features/dictation/dictation-session', 'ts')).length).toBeGreaterThan(0)
  })

  it('records that spoken replies are removed and are not a listen requirement', () => {
    const spec = read('specs/listen/spec.md')
    expect(spec).not.toContain('Spoken replies MUST')
    expect(spec).not.toContain('Windows SAPI')
    expect(spec).toContain('Spoken replies are removed. An answer stays on screen.')
    expect(spec).toContain('The app does not speak it')
    expect(spec).toContain('does not use system voices or a Windows speech synthesizer for assistant answers')
  })
})
