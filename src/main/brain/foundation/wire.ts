import { runBrainStructureCli } from './cli'
import { createCompanyBrain, installCompanyBrain, previewCompanyShare, shareToCompanyBrain } from './company'
import { checkBrainHealth } from './health'
import { rebuildIndexes } from './indexes'
import { listFiles } from './io'
import { legacyConceptKind } from './legacy-map'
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
import { writePerson } from './writer'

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
