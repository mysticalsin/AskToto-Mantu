import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../test-helpers/module-source'

function src(specifier: string): string {
  return readModuleSource(__dirname, specifier).text
}

const CALLERS = ['./dust', '../store', '../dust-oauth', '../dust-projects'] as const

describe('one Dust client', () => {
  it('constructs DustAPI in one module, which Ask and the coach both reach', () => {
    for (const specifier of CALLERS) {
      expect(src(specifier), specifier).not.toMatch(/new DustAPI\b/)
    }
    expect(src('./dust-client').match(/new DustAPI\b/g)).toEqual(['new DustAPI'])
    expect(src('../llm')).toMatch(/case 'dust':\s*\n\s*return streamDust/)
    const coach = src('../features/live-coach/coach-call')
    expect(coach).toMatch(/runTranscriptCompletion/)
    expect(coach).not.toMatch(/new DustAPI|dust\.tt/)
    expect(src('../import-recap')).toMatch(/deps\.createStream\(/)
    const index = src('../index')
    expect(index).toMatch(/translationProviderDeps/)
    expect(index).toMatch(/createStream/)
  })
})
