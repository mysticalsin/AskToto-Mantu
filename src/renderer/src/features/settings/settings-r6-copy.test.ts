import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../../test-helpers/module-source'

const read = (f: string): string => readFileSync(join(__dirname, f), 'utf8')

describe('R6 settings copy', () => {
  it('AI provider cards use Limit reached, and the CLI card says Connected', () => {
    for (const f of ['AiSection.tsx', 'DustSetup.tsx']) {
      expect(read(f)).not.toMatch(/<CircleCheck size=\{12\} \/> (?:Active|Connected)/)
    }
    const card = readFileSync(join(__dirname, '../../components/AiConnectCard.tsx'), 'utf8')
    expect(card).toMatch(/limitRow\s*\?\s*'Limit reached'\s*:\s*'Connected'/)
    expect(card).toContain('Connect CLI')
  })
  it('unified dictation section has no wake-word row and retired VoiceActionsSection is gone', () => {
    expect(() => readModuleSource(__dirname, './VoiceActionsSection')).toThrow(/did not resolve/)
    const src = readModuleSource(__dirname, './DictationSection').text
    expect(src).not.toMatch(/Hey Métis|wakeWord|wakeOpen/)
  })
})
