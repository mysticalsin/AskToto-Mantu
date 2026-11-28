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

// A real name stays on the line. A voice cluster is not a person, so it is not sent as Speaker 1.
describe('importedTranscriptText preserves diarization names for the recap prompt', () => {
  it('uses a person label and does not hard-code every line as SPEAKER', () => {
    const start = recapSrc.indexOf('export function importedTranscriptText')
    expect(start).toBeGreaterThan(-1)
    const body = recapSrc.slice(start, start + 400)
    expect(body).toContain('importSpeakerLabel')
    expect(body).not.toMatch(/`SPEAKER: \$\{line\.text\}`/)
    expect(recapSrc).not.toContain('e.g. "Speaker 1"')
  })
})

describe('ASR echo defense returns echo:true so the renderer can act (Parakeet / Apple / Whisper)', () => {
  it('parakeetFeed and appleSpeechFeed return { text: "", echo: true } on operator bleed', () => {
    expect(indexSrc).toMatch(/if \(label\?\.echo\) return \{ text: '', echo: true \}/)
  })

  it('speakerEmbed returns { echo: true } so Whisper can drop the already-committed THEM line', () => {
    const start = indexSrc.indexOf('ipcMain.handle(IPC.speakerEmbed')
    const body = indexSrc.slice(start, start + 1200)
    expect(body).toMatch(/if \(label\?\.echo\) return \{ echo: true/)
  })
})

// Live partial-output preservation and non-success outcomes are executed in live-completion.test.ts
// (including >200 characters, Dust EOF, network failure, CLI timeout and real hedge ownership), with
// renderer composition in components/live-completion.test.tsx and state.useAsk.test.ts. The old source
// assertion requiring a >=200-character error to emit streamDone encoded the false-success defect.

describe('brain status failedFiles excludes pending deferred ingest', () => {
  it('filters with isPendingIngestRecord so consolidation-queued meetings are not red "failed"', () => {
    expect(brainIpcSrc).toMatch(/failedFiles: Object\.entries\(idx\.ingested\)/)
    expect(brainIpcSrc).toMatch(/!v\.ok && !isPendingIngestRecord\(v\)/)
  })
})
