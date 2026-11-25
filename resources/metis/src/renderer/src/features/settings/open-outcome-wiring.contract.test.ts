/** The four buttons whose result used to be dropped (BUTTONS.md SILENT rows) must read it. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (p: string): string => readFileSync(join(__dirname, p), 'utf8')

describe('refused opens are surfaced', () => {
  it('Open the folder for Claude does not discard the result', () => {
    const src = read('IntelligenceTab.tsx')
    expect(src).not.toMatch(/void window\.toto\.openBrainForClaude\(\)/)
    expect(src).toMatch(/OpenClaudeFolderButton/)
  })
  it('Open graph reads the opened path', () => {
    const src = read('IntelligenceTab.tsx')
    expect(src).not.toMatch(/onClick=\{\(\) => void window\.toto\.graphifyOpenGraph/)
    expect(src).toMatch(/openGraphMessage\(/)
  })
  it('Cloudflare connect goes through the hook that keeps the error', () => {
    const src = read('AiSection.tsx')
    expect(src).not.toMatch(/void window\.toto\.cloudflareConnect\(\)/)
    expect(src).toMatch(/useCloudflareConnect\(patch\)/)
    expect(src).toMatch(/<CloudflareConnectError/)
  })
  it('Reset lock in the brain view reads { ok }', () => {
    const src = read('../../components/BrainView.tsx')
    expect(src).toMatch(/brainClearJournalCorruption\(\)\s*\n\s*if \(!\w+\.ok\)/)
  })
})
