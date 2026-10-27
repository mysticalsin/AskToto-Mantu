/**
 * Honest wording for the one-button "delete all meetings" flow (recall:deleteAll). That flow erases the meetings, the
 * knowledge store (.brain and its backup), the published wiki mirror, the graph, voiceprints, import jobs, the
 * time-saved log and the live-meeting journal. It does NOT erase conversations, user/dictation memory, context
 * snapshots, participant notes, crash reports or the log: only the separate "Erase my Métis data" flow covers those.
 * The copy must not claim more than that (SEC NEW-7).
 */
export const DELETE_ALL_MEETINGS_TITLE = 'Delete all meetings and knowledge data'
export const DELETE_ALL_MEETINGS_EMPTY_MESSAGE = 'Delete all meeting data on this device?'
export const DELETE_ALL_MEETINGS_DETAIL =
  'This permanently removes every saved transcript, the knowledge graph, voice signatures and the activity logs from this device. ' +
  'It does not remove conversations, memory, notes, crash reports or logs: use "Erase my Métis data" for those. This cannot be undone.'
export const DELETE_ALL_MEETINGS_SETTINGS_DESC =
  'Permanently removes every saved meeting, the knowledge graph and voice signatures from this device. Conversations, memory and logs are erased separately with "Erase my Métis data". Cannot be undone.'
