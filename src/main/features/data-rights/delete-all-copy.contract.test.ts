import { type DataStoreId, dataStoresFor } from '@shared/data-store-inventory'
import { DELETE_ALL_MEETINGS_DETAIL, DELETE_ALL_MEETINGS_SETTINGS_DESC } from '@shared/delete-all-copy'
import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'
import { DELETE_ALL_ERASED_STORE_IDS } from './erasers'

/** R1: the words the confirmation and Settings copy must contain for each store the flow erases. */
const COPY_TERM: Record<string, RegExp> = {
  'brain-backup': /knowledge graph/i,
  voiceprints: /voice signatures/i,
  'import-jobs': /transcript/i,
  'time-saved-log': /time-saved log/i,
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
    const src = readModuleSource(__dirname, './erasers').text
    for (const m of src.matchAll(
      /\[\s*'([a-z0-9-]+)',\s*\(\) => (?:crashLogs|minidumps|participantNotes|leftovers)\(/g
    )) {
      expect(ids, `sweep store ${m[1]} missing from DELETE_ALL_ERASED_STORE_IDS`).toContain(m[1])
    }
    expect([...ids].sort()).toEqual(Object.keys(COPY_TERM).sort())
    for (const id of ids) {
      expect(DELETE_ALL_MEETINGS_DETAIL, `dialog detail does not name ${id}`).toMatch(COPY_TERM[id])
      expect(DELETE_ALL_MEETINGS_SETTINGS_DESC, `settings copy does not name ${id}`).toMatch(COPY_TERM[id])
    }
  })

  // AUDIT3-N5: the copy must not promise MORE than is erased. Stores the inventory marks erase:'retain'
  // (settings.json, audit.log, receipts, identity records) survive delete-all, so no copy may claim them gone.
  it('does not over-claim: nothing the inventory retains is described as removed, and the kept data is disclosed', () => {
    const OVERCLAIM: Record<string, RegExp> = {
      settings: /preferences|\bsettings\b/i,
      'audit-log': /activity logs?|audit/i,
      'erasure-receipts': /receipts?\b(?!.*crash)|erasure/i,
      identity: /\baccount\b|identity/i
    }
    const retained = dataStoresFor('retain').map((r) => r.id as string)
    expect([...retained].sort()).toEqual(Object.keys(OVERCLAIM).sort())
    const removalSentence = (t: string): string => t.split(/This cannot be undone|Cannot be undone|Kept:|Keeps:/)[0]
    for (const [name, text] of [
      ['dialog detail', DELETE_ALL_MEETINGS_DETAIL],
      ['settings copy', DELETE_ALL_MEETINGS_SETTINGS_DESC]
    ] as const) {
      for (const id of retained) {
        expect(OVERCLAIM[id].test(removalSentence(text)), `${name} claims removal of retained store ${id}`).toBe(false)
      }
      expect(text, `${name} must say what is kept`).toMatch(/\bkeeps?\b|\bkept\b|stays/i)
    }
  })

  // AUDIT4-S1: many more stores survive than the four retained ones (tasks, tool pushes, receipts, browser
  // profile, main log, master key...). The kept list must therefore be open-ended and point to the full erase.
  it('does not under-claim what is kept: open-ended wording that points to Erase my Métis data', () => {
    const erased = new Set<string>(DELETE_ALL_ERASED_STORE_IDS)
    const retained = new Set(dataStoresFor('retain').map((r) => r.id as string))
    const survivors = dataStoresFor('delete')
      .map((r) => r.id as string)
      .filter((id) => !erased.has(id))
    // there ARE surviving non-retained stores (so a closed list of four would under-claim)
    expect(survivors.filter((id) => !retained.has(id)).length).toBeGreaterThan(0)
    for (const text of [DELETE_ALL_MEETINGS_DETAIL, DELETE_ALL_MEETINGS_SETTINGS_DESC]) {
      expect(text).toMatch(/\band other\b|\bother (?:data|stores|records)\b/i)
      expect(text).toMatch(/Erase my Métis data/)
    }
  })
})
