/**
 * Meeting alerts. A calendar notification needs Microsoft sign-in. Until that is known, the row keeps the
 * OS view. Once sign-in is known to be missing, the switch shows off and does not write the saved choice.
 * `managedChip` is only the organisation lock: ToggleRow would otherwise treat this disable as managed.
 */
export function meetingAlertsControl(input: {
  /** Stored preference. Left as it is while signed out; the row does not show it and does not write it. */
  savedOn: boolean
  signedIn: boolean | null
  /** What the OS notification view would show. Used only once sign-in is not known to be missing. */
  osOn: boolean
  managed: boolean
}): { on: boolean; disabled: boolean; managedChip: boolean; writes: boolean; desc: string | null } {
  if (input.signedIn === false) {
    // savedOn is the stored preference. It is not shown and not written from this row.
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
    on: input.osOn,
    disabled: input.managed,
    managedChip: input.managed,
    writes: !input.managed,
    desc: null
  }
}
