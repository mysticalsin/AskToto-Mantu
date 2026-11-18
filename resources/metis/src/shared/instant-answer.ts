/** instant-answer.ts: exact arithmetic answered locally, with no model call (seam: always declines). */
export interface InstantAnswerInput {
  prompt: string
  mode: string
  depth?: string
  inputOrigin?: string
  hasAttachments?: boolean
  hasScreenContext?: boolean
}

export function instantAnswer(_input: InstantAnswerInput): string | null {
  return null
}
