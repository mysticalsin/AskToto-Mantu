/** The delete-all confirm. A known empty meeting list must not say transcripts will be removed. */
export function deleteAllMeetingsDialog(meetingCount: number): {
  title: string
  message: string
  detail: string
  confirm: string
} {
  if (meetingCount > 0) {
    return {
      title: 'Delete saved meetings',
      message: `Delete all ${meetingCount} saved meeting${meetingCount === 1 ? '' : 's'}?`,
      detail:
        'This permanently removes every saved transcript, note, and the knowledge graph from this device. This cannot be undone.',
      confirm: 'Delete meetings'
    }
  }
  return {
    title: 'Notes and graph',
    message: 'There is no saved meeting. Delete notes and the knowledge graph on this device?',
    detail:
      'No saved transcript was found. Notes and the knowledge graph on this device are still removed. This cannot be undone.',
    confirm: 'Delete notes and graph'
  }
}
