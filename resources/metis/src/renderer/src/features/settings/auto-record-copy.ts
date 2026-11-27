/** What Auto record meetings says, given whether Microsoft sign-in can start a recording. */
export function autoRecordMeetingsDesc(input: { signedIn: boolean | null; savedOn: boolean }): string {
  if (input.signedIn === true) return 'Starts recording when a calendar meeting begins.'
  if (input.signedIn === null) {
    return 'Starts recording when a calendar meeting begins, after Microsoft sign-in.'
  }
  if (input.savedOn) return 'This cannot start until Microsoft sign-in is set up below.'
  return 'This stays off until Microsoft sign-in is set up below.'
}
