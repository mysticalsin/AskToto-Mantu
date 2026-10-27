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
  'memory and preferences, suggestions and routines, meeting notes and drafts, crash reports and the activity logs ' +
  'from this device. This cannot be undone.'
export const DELETE_ALL_MEETINGS_SETTINGS_DESC =
  'Permanently removes every saved meeting, the knowledge graph, voice signatures, conversations, memory, notes and crash reports from this device. Cannot be undone.'
