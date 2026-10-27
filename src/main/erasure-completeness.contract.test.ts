import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { sourceIndexOf } from '../../scripts/lib/source-layout'
import { ipcModuleSource } from '../../scripts/lib/ipc-module-source'

/**
 * Erasure completeness — "Delete all Metis data" is a GDPR right-to-erasure promise ("This permanently
 * removes every saved transcript, note, and the knowledge graph from this device"), so every DERIVED
 * plaintext copy of a meeting has to go with the transcripts: the `.brain/` store, the published
 * `wiki/` mirror (written with `encrypt: false` by design), and the userData/graph artifacts.
 *
 * src/main/index.ts boots Electron at import time and each of these seams is a closure inside an
 * ipcMain handler, so there is no index.test.ts anywhere in this repo — this pins the wiring against the
 * actual source, exactly as index-audit-fixes.contract.test.ts / settings-write-boundary.contract.test.ts
 * do. The behavior of the pieces the handler calls is tested for real next to each of them: removeWiki in
 * brain/publish.test.ts, purgeGraphArtifacts in graphify.test.ts, purgeBrain in brain/brain.test.ts.
 */
const indexSrc = readFileSync(join(__dirname, 'index.ts'), 'utf8')
const recallIpcSrc = ipcModuleSource('recall-ipc')
const brainIpcSrc = ipcModuleSource('brain-ipc')

/** Slice the source from `from` up to (excluding) the next occurrence of `to`. Sliced inside each test so
 *  one drifted marker reports as its own failure instead of aborting collection for the whole file. */
function sliceBetween(from: string, to: string, source = indexSrc): string {
  const start = sourceIndexOf(source, from)
  expect(start, `marker not found: ${from}`).toBeGreaterThan(-1)
  const end = sourceIndexOf(source, to, start + 1)
  expect(end, `end marker not found after ${from}: ${to}`).toBeGreaterThan(-1)
  return source.slice(start, end)
}

/** Slice `source` from `from` to its end — for the last handler of a register function module. */
function sliceToEnd(from: string, source: string): string {
  const start = sourceIndexOf(source, from)
  expect(start, `marker not found: ${from}`).toBeGreaterThan(-1)
  return source.slice(start)
}

describe('MQA-149 — a full erasure takes the published wiki mirror with it', () => {
  const deleteAll = (): string => sliceToEnd('ipcMain.handle(IPC.recallDeleteAll', recallIpcSrc)

  it('deletes the cleartext wiki/ mirror alongside the transcripts, the brain and the graph', () => {
    // A plain statement, never guarded: a mirror outlives publishBrainPages being turned off whenever
    // that removal failed, so gating this on the current setting would leave exactly the copy erasure is
    // asked to remove.
    expect(deleteAll()).toMatch(/^ +const wiki = removeWiki\(getSettings\(\)\)$/m)
  })

  it('reports a mirror it could not remove instead of returning a silent success', () => {
    const body = deleteAll()
    expect(body).toMatch(/wikiRemoved: wiki\.ok/)
    expect(body).toMatch(/if \(!wiki\.ok\)/)
    expect(body).toMatch(/\.\.\.result,[\s\S]*?ok: false,[\s\S]*?error:/)
  })

  it('reports preserved brain-index removal failure instead of returning transcript-delete success', () => {
    const body = deleteAll()
    expect(body).toMatch(/brainPurged: brainPurge\.ok/)
    expect(body).toMatch(/if \(!brainPurge\.ok\)/)
    expect(body).toMatch(/\.\.\.result,[\s\S]*?ok: false,[\s\S]*?Mantu Intelligence data could not be fully removed/)
  })

  it('still purges the derived artifacts when the meetings were already deleted one-by-one', () => {
    // The old `if (meetings.length === 0) return { ok: true, deleted: 0 }` returned BEFORE purgeBrain,
    // purgeGraphArtifacts and the wiki removal — an empty meetings folder is not an empty profile.
    expect(deleteAll()).not.toMatch(/meetings\.length === 0\) return/)
  })

  it('removes the deleted meeting note card on the single-delete path', () => {
    // recallDelete only requested a source refresh, and maybeStartSourceRefresh bails on a busy queue /
    // pending replay / no usable provider — so the orphan card could outlive the transcript forever.
    expect(sliceBetween('ipcMain.handle(IPC.recallDelete,', '// Recall rename:', recallIpcSrc)).toMatch(
      /publishMeetingCard\(getSettings\(\), safeName\)/
    )
  })
})

describe('SEC M4/M5 — delete-all covers the brain backup, voiceprints, import jobs and the time-saved log, and is honest', () => {
  const deleteAll = (): string => sliceToEnd('ipcMain.handle(IPC.recallDeleteAll', recallIpcSrc)

  it('runs the residue eraser unconditionally and audits whether it succeeded', () => {
    const body = deleteAll()
    expect(body).toMatch(/await eraseDeleteAllResidue\(/)
    expect(body).toMatch(/residueRemoved: residue\.ok/)
  })

  it('returns ok:false when something remained instead of a silent success', () => {
    expect(deleteAll()).toMatch(/if \(!residue\.ok\) \{[\s\S]*?\.\.\.result,[\s\S]*?ok: false,[\s\S]*?error:/)
  })

  it('the inventory lists each leftover store as a delete row with a path the eraser removes', async () => {
    const { DATA_STORES } = await import('@shared/data-store-inventory')
    const paths = (id: string): readonly string[] => DATA_STORES.find((e) => e.id === id)?.paths ?? []
    expect(paths('voiceprints')).toEqual(expect.arrayContaining(['voiceprints.json', 'voiceprints.bin']))
    expect(paths('import-jobs')).toContain('import-jobs')
    expect(paths('time-saved-log')).toContain('time-saved.jsonl')
    expect(DATA_STORES.find((e) => e.id === 'brain-backup')?.erase).toBe('delete')
  })
})

describe('MQA-170 — the graph purge covers the runner directory and only audits a purge that happened', () => {
  it('gates the graph.purged audit line on the purge actually removing something', () => {
    // purgeGraphIfEncryptedAndStale runs on EVERY settingsGet poll and at boot: auditing unconditionally
    // once the predicate widens past graph.html would write a graph.purged record forever.
    const fn = sliceBetween('function purgeGraphIfEncryptedAndStale', 'let lastAppliedManagedSnapshot')
    expect(fn).toMatch(
      /if \(getSettings\(\)\.encryptTranscripts && purgeGraphArtifacts\(\)\) auditLog\('graph\.purged'/
    )
    expect(fn).not.toMatch(/graphHtml\(\)/)
  })

  it('gates the settingsSet-time audit line the same way', () => {
    const edge = sliceBetween('// At-rest encryption just turned on', '// publishBrainPages turned off')
    expect(edge).toMatch(/if \(!wasEncrypted && next\.encryptTranscripts && purgeGraphArtifacts\(\)\)/)
  })
})

describe('MQA-230 — single-meeting delete erases its derived data without waiting for a provider', () => {
  const singleDelete = (): string => sliceBetween('ipcMain.handle(IPC.recallDelete,', '// Recall rename:', recallIpcSrc)

  it('excises the extraction + ledger row synchronously, before the deferred refresh', () => {
    // The deferred source refresh no-ops for as long as no provider is usable, so the meeting's own
    // extraction JSON (verbatim quotes, commitments) used to outlive the transcript indefinitely.
    const body = singleDelete()
    const excise = body.indexOf('exciseDeletedMeeting(getSettings(), safeName)')
    const refresh = body.indexOf('requestSourceRefresh(getSettings())')
    expect(excise, 'recallDelete must call exciseDeletedMeeting').toBeGreaterThan(-1)
    expect(refresh, 'the deferred refresh stays (entity residue still re-derives)').toBeGreaterThan(-1)
    expect(excise, 'excise runs BEFORE the refresh request').toBeLessThan(refresh)
  })

  it('a locked extraction file is logged, never silently ignored and never a failed delete', () => {
    const body = singleDelete()
    expect(body).toMatch(/if \(!gone\) mainLog\.warn/)
    expect(body).toMatch(/\.catch\(\(error\) => \{[\s\S]*?excise failed for a deleted meeting/)
  })

  it('exciseDeletedMeeting removes the extraction file and the index ledger row', () => {
    const ingestSrc = readFileSync(join(__dirname, 'brain', 'ingest.ts'), 'utf8')
    const start = ingestSrc.indexOf('export async function exciseDeletedMeeting')
    expect(start).toBeGreaterThan(-1)
    const body = ingestSrc.slice(start, start + 1000)
    expect(body).toMatch(/removeMeetingExtraction\(s, extractionSlug\(key\)\)/)
    expect(body).toMatch(/delete idx\.ingested\[key\]/)
    expect(body).toMatch(/idx\.revision \+= 1/)
    // BRAIN-S1: everything derived from the meeting is retracted first, while the extraction still names it.
    expect(body).toMatch(/await retractMeeting\(s, key\)/)
    expect(body.indexOf('retractMeeting(s, key)')).toBeLessThan(body.indexOf('removeMeetingExtraction('))
  })

  it('import cancel goes through deleteMeetingAndRetract (which runs exciseDeletedMeeting)', () => {
    expect(indexSrc).toMatch(/deleteMeetingAndRetract as deleteMeeting/)
  })

  it('flagging a meeting confidential retracts its derived data (plan D3)', () => {
    const body = sliceBetween(
      'ipcMain.handle(IPC.recallSetConfidential,',
      'ipcMain.handle(IPC.recallSetCrmPushed',
      recallIpcSrc
    )
    expect(body).toMatch(/retractMeeting\(s, parsed\.data\.file, \{ reason: 'confidential' \}\)/)
    expect(body.indexOf('retractMeeting(')).toBeLessThan(body.indexOf('publishAll(s)'))
  })

  it('the pending entity residue is visible, not silent: brainStatus carries cleanupPending', () => {
    const status = sliceBetween('ipcMain.handle(IPC.brainStatus', 'ipcMain.handle(IPC.brainRead', brainIpcSrc)
    expect(status).toMatch(/cleanupPending: idx\.sourceRefreshRequested === true/)
  })

  it('the confirm dialog now names the extracted knowledge it deletes', () => {
    expect(singleDelete()).toMatch(/its extracted knowledge from this device/)
  })
})
