/**
 * Honest wording for the one-button "delete all" flow (recall:deleteAll). That flow erases the meetings, the
 * knowledge store (.brain and its backup), the published wiki mirror, the graph, voiceprints, import jobs, the
 * time-saved log, the live-meeting journal and (SEC-212 NEW-7) conversations, conversation workspace, user and
 * dictation memory, suggestions, routines, assistants, context snapshots, participant notes, crash logs and
 * minidumps (see DELETE_ALL_RESIDUE_PATH_STORES in data-rights/erasers.ts). The copy must name that scope: a
 * confirmation that says less than the flow erases hides an irreversible loss (R1).
 */
export const DELETE_ALL_MEETINGS_TITLE = 'Delete all meetings, conversations and memory'
export const DELETE_ALL_MEETINGS_EMPTY_MESSAGE = 'Delete all meetings, conversations and memory on this device?'
export const DELETE_ALL_MEETINGS_DETAIL =
  'This permanently removes every saved transcript, the knowledge graph, voice signatures, your conversations, ' +
  'and memory, suggestions, routines and assistants, setup interview answers, context snapshots, ' +
  'meeting notes and drafts, crash reports and diagnostics, and the time-saved log from this device. ' +
  'This cannot be undone. Métis keeps your settings, the audit log (no content), erasure receipts, account records ' +
  'and other data such as logs, task and connector data. Use Erase my Métis data in Settings to remove everything.'
export const DELETE_ALL_MEETINGS_SETTINGS_DESC =
  'Permanently removes every saved meeting transcript, the knowledge graph, voice signatures, conversations, memory, ' +
  'suggestions, routines and assistants, setup interview answers, context snapshots, meeting notes and drafts, ' +
  'crash reports and diagnostics, and the time-saved log from this device. Cannot be undone. ' +
  'Settings, the audit log (no content), erasure receipts, account records and other data such as logs, task and ' +
  'connector data are kept. Use Erase my Métis data to remove everything.'
