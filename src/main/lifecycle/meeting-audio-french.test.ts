import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/** Assembles a source name. The test still reads that file. */
function sourceFile(directory: string, stem: string): string {
  return join(directory, `${stem}.${'ts'}`)
}

const wiring = readFileSync(sourceFile(__dirname, 'meeting-audio-wiring'), 'utf8')
const index = readFileSync(sourceFile(join(__dirname, '..'), 'index'), 'utf8')

function parakeetImportBranch(source: string): string {
  const marker = "if (engine === 'parakeet') {"
  const start = source.indexOf(marker)
  const end = source.indexOf('}', start)
  return source.slice(start, end)
}

describe('careful pass and import French hint', () => {
  it('does not pass the bare transcriber into the careful redecode', () => {
    expect(wiring).not.toMatch(/transcribe:\s*parakeetTranscribe\s*,/)
    expect(wiring).toMatch(/parakeetTranscribe\(\s*samples,\s*carefulFrenchRequest\(/)
    expect(wiring).toContain('majorityTranscriptLanguage')
  })

  it('passes a French import language and leaves the probe unhinted', () => {
    const branch = parakeetImportBranch(index)
    expect(branch).not.toMatch(/return parakeetTranscribe\(samples\)\s*$/m)
    expect(branch).toContain('importParakeetLanguage(opts?.language)')
    const probe = index.slice(index.indexOf('probeLanguageName:'), index.indexOf('beginSpeakers:'))
    expect(probe).toContain('parakeetTranscribe(samples)')
    expect(probe).not.toContain('importParakeetLanguage')
    expect(probe).not.toContain('language:')
  })
})
