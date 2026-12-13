import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ipcModuleSource } from '../../scripts/lib/ipc-module-source'

// Source-contract lock for the imported-recording auto-summary path (runImportedRecap lives in
// import-recap.ts; index.ts is a thin wiring wrapper).
//
// Older source-contract coverage remains for import wiring and diarization. Stream completion behavior
// is exercised through runImportedRecap/provider callbacks in import-recap.test.ts.
const indexSrc = readFileSync(join(__dirname, 'index.ts'), 'utf8')
const brainIpcSrc = ipcModuleSource('brain-ipc')
const recapSrc = readFileSync(join(__dirname, 'import-recap.ts'), 'utf8')

// Diarized import lines carry line.name ("Jane Doe" / "Speaker N"). The recap prompt asks the model to
// attribute by those labels — flattening every line to bare "SPEAKER:" erased attribution and made every
// import look like one anonymous talker.
describe('importedTranscriptText preserves diarization names for the recap prompt', () => {
  it('formats each line as `${line.name || SPEAKER}: text`, not a hard-coded SPEAKER label', () => {
    const start = recapSrc.indexOf('export function importedTranscriptText')
    expect(start).toBeGreaterThan(-1)
    const body = recapSrc.slice(start, start + 500)
    expect(body).toMatch(/\$\{line\.name\?\.trim\(\) \|\| 'SPEAKER'\}: \$\{line\.text\}/)
    expect(body).not.toMatch(/`SPEAKER: \$\{line\.text\}`/)
  })
})

describe('ASR echo defense returns echo:true so the renderer can act (Parakeet / Apple / Whisper)', () => {
  const feedSrc = ipcModuleSource('asr-feed-ipc')

  it('parakeetFeed and appleSpeechFeed return { text: "", echo: true } on operator bleed', () => {
    expect(feedSrc).toMatch(/if \(label\?\.echo\) return \{ text: '', echo: true \}/)
  })

  it('speakerEmbed returns { echo: true } so Whisper can drop the already-committed THEM line', () => {
    const start = feedSrc.indexOf('ipcMain.handle(IPC.speakerEmbed')
    const body = feedSrc.slice(start, start + 1200)
    expect(body).toMatch(/if \(label\?\.echo\) return \{ echo: true/)
  })
})

// Live partial-output preservation and non-success outcomes are executed in live-completion.test.ts
// (including >200 characters, Dust EOF, network failure and CLI timeout), with
// renderer composition in components/live-completion.test.tsx and state.useAsk.test.ts. The old source
// assertion requiring a >=200-character error to emit streamDone encoded the false-success defect.

describe('brain status failedFiles excludes pending deferred ingest', () => {
  it('filters with isPendingIngestRecord so consolidation-queued meetings are not red "failed"', () => {
    expect(brainIpcSrc).toMatch(/for \(const \[file, v\] of Object\.entries\(idx\.ingested\)\)/)
    expect(brainIpcSrc).toMatch(
      /if \(v\.ok\) ingestedFiles\.push\(file\)\s*\n\s*else if \(!isPendingIngestRecord\(v\)\) failedFiles\.push\(file\)/
    )
    expect(brainIpcSrc).toMatch(/\bfailedFiles,/)
  })
})
