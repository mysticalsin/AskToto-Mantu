import { dirname, join } from 'node:path'
import { memoryAccess } from '../../memory-partition/memory-access'
import { runBrainStructureCli } from './cli'
import { createCompanyBrain, installCompanyBrain, previewCompanyShare, shareToCompanyBrain } from './company'
import { checkBrainHealth } from './health'
import { rebuildIndexes } from './indexes'
import { listFiles } from './io'
import { legacyConceptKind } from './legacy-map'
import { setListenFoundationHook } from './listen-hook'
import {
  foundationStatus,
  runDueFoundationHealth,
  scheduleFoundationMigration,
  startReorganize,
  startRestore
} from './maintain'
import { migrateBrain, planMigration, restoreBrain } from './migrate'
import { foundationRoot } from './paths'
import { foundationAskLines, queryBrain } from './reader'
import { slugifyConcept } from './slug'
import { renderPage } from './text'
import { ensureDataSource, writeMeeting, writePerson } from './writer'

export function attachFoundation(): void {
  setListenFoundationHook(async (settings, input) => {
    if (settings.encryptTranscripts) return
    const savedDir = input.file.includes('/') || input.file.includes('\\') ? dirname(input.file) : ''
    const access = memoryAccess()
    const root =
      savedDir && access.status === 'ok' ? join(savedDir, access.relRoot) : foundationRoot(settings)
    if (!root) return
    const when = new Date(input.startedAt)
    if (Number.isNaN(when.getTime())) return
    const title = input.title.trim() || 'Meeting'
    const wrote = await writeMeeting(root, {
      title,
      date: when.toISOString().slice(0, 10),
      summary: title,
      people: [{ name: 'You' }],
      now: when.toISOString()
    })
    if (!wrote.ok) return
    await ensureDataSource(root, 'listen', 'Listen', 'Live capture in the meetings folder')
  })
}

export function detachFoundation(): void {
  setListenFoundationHook(null)
}

export { runDueFoundationHealth, foundationStatus, scheduleFoundationMigration, startReorganize, startRestore }

/** Keeps every foundation module on the production graph. */
export const foundationWired = {
  runBrainStructureCli,
  createCompanyBrain,
  installCompanyBrain,
  previewCompanyShare,
  shareToCompanyBrain,
  checkBrainHealth,
  rebuildIndexes,
  listFiles,
  legacyConceptKind,
  migrateBrain,
  planMigration,
  restoreBrain,
  foundationRoot,
  foundationAskLines,
  queryBrain,
  slugifyConcept,
  renderPage,
  writePerson
}
