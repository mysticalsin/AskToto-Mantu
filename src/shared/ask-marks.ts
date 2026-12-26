/** Facts main records on an ask. The IPC schema does not list them, so a renderer value is stripped. */
export interface AskMarks {
  /** This ask was about the screen, whatever evidence replaced the picture. */
  aboutScreen?: true
  /** A background job whose payload is its whole order. */
  job?: true
  /** The prompt before main filled the transcript into it. */
  goalWords?: string
}
