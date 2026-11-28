/**
 * Auto record meetings. A recording needs a microphone or a speaker, and Microsoft sign-in to know
 * when a calendar meeting begins. The row shows off and does not write the saved choice until both
 * are true. `managedChip` is only the organisation lock.
 */
export function autoRecordMeetingsControl(input: {
  signedIn: boolean | null
  savedOn: boolean
  managed: boolean
  /** Known only once the device list has arrived, and only when both counts are zero. */
  noAudio: boolean | null
}): { on: boolean; disabled: boolean; managedChip: boolean; writes: boolean; desc: string } {
  if (input.noAudio == null) {
    return {
      on: false,
      disabled: true,
      managedChip: input.managed,
      writes: false,
      desc: 'Checking whether a microphone or speaker is connected.'
    }
  }
  if (input.noAudio) {
    return {
      on: false,
      disabled: true,
      managedChip: input.managed,
      writes: false,
      desc: 'No microphone or speaker was found, so a meeting cannot be recorded.'
    }
  }
  if (input.signedIn === false) {
    void input.savedOn
    return {
      on: false,
      disabled: true,
      managedChip: input.managed,
      writes: false,
      desc: 'This stays off until Microsoft sign-in is set up below.'
    }
  }
  return {
    on: input.savedOn,
    disabled: input.managed,
    managedChip: input.managed,
    writes: !input.managed,
    desc:
      input.signedIn === null
        ? 'Starts recording when a calendar meeting begins, after Microsoft sign-in.'
        : 'Starts recording when a calendar meeting begins.'
  }
}
