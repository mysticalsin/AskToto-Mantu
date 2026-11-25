import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (f: string): string => readFileSync(join(__dirname, f), 'utf8')

describe('R6 settings copy', () => {
  it('AI provider cards use one status vocabulary: Ready / Limit reached, never Active or Connected', () => {
    for (const f of ['AiSection.tsx', 'DustSetup.tsx']) expect(read(f)).not.toMatch(/<CircleCheck size=\{12\} \/> (?:Active|Connected)/)
    expect(readFileSync(join(__dirname, '../../components/AiConnectCard.tsx'), 'utf8')).toMatch(/limitRow\s*\?\s*'Limit reached'\s*:\s*'Ready'/)
  })
  it('the Hey Métis row is not rendered while its gate is closed', () => {
    const src = read('VoiceActionsSection.tsx')
    expect(src).toMatch(/\{wakeOpen && \(\s*<ToggleRow/)
    expect(src).not.toContain('wakeUnavailable')
  })
})
