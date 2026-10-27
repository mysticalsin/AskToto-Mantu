import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DataStoreId } from '@shared/data-store-inventory'
import { DELETE_ALL_MEETINGS_DETAIL, DELETE_ALL_MEETINGS_SETTINGS_DESC } from '@shared/delete-all-copy'
import { describe, expect, it } from 'vitest'
import { DELETE_ALL_ERASED_STORE_IDS } from './erasers'

/** R1: the words the confirmation and Settings copy must contain for each store the flow erases. */
const COPY_TERM: Record<string, RegExp> = {
  'brain-backup': /knowledge graph/i,
  voiceprints: /voice signatures/i,
  'import-jobs': /transcript/i,
  'time-saved-log': /activity logs/i,
  'meeting-journal': /transcript/i,
  'save-receipts': /transcript/i,
  conversations: /conversations/i,
  'conversation-workspace': /conversations/i,
  'user-memory': /memory/i,
  'dictation-memory': /memory/i,
  suggestions: /suggestions/i,
  routines: /routines/i,
  assistants: /assistants/i,
  'onboarding-interview': /setup interview/i,
  'context-snapshots': /context snapshots/i,
  'stall-bundles': /diagnostics/i,
  'crash-logs': /crash reports/i,
  'crashpad-minidumps': /crash reports/i,
  'participant-notes': /meeting notes/i,
  'meeting-drafts': /drafts/i
}

describe('delete-all copy matches what the eraser deletes (R1)', () => {
  it('every erased store is named by the confirmation and the Settings copy, and the map has no stale entry', () => {
    const ids: DataStoreId[] = [...DELETE_ALL_ERASED_STORE_IDS]
    // The sweep's own-file list in erasers.ts must be fully covered by the exported list.
    const src = readFileSync(join(__dirname, 'erasers.ts'), 'utf8')
    for (const m of src.matchAll(/\[\s*'([a-z0-9-]+)',\s*\(\) => (?:crashLogs|minidumps|participantNotes|leftovers)\(/g)) {
      expect(ids, `sweep store ${m[1]} missing from DELETE_ALL_ERASED_STORE_IDS`).toContain(m[1])
    }
    expect([...ids].sort()).toEqual(Object.keys(COPY_TERM).sort())
    for (const id of ids) {
      expect(DELETE_ALL_MEETINGS_DETAIL, `dialog detail does not name ${id}`).toMatch(COPY_TERM[id])
      expect(DELETE_ALL_MEETINGS_SETTINGS_DESC, `settings copy does not name ${id}`).toMatch(COPY_TERM[id])
    }
  })
})
