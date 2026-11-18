export interface CoachActions {
  canDraftEmail: boolean
  onDraftEmail(payload: { subject: string; body: string }): Promise<{ ok: boolean; error?: string }>
  onSaveAction(item: { text: string; owner: string | null; dueText: string | null }): Promise<boolean>
}

export function useCoachActions(_i: { savedPath: string | null; startedAt: number }): CoachActions {
  return {
    canDraftEmail: false,
    onDraftEmail: async () => ({ ok: false }),
    onSaveAction: async () => false
  }
}
