/** Remembers why the last Start was refused before it reached main, so the page can say it in one specific sentence. */
export type MeetingStartDenial = 'no-gesture'

export function createStartDenialTracker() {
  let last: MeetingStartDenial | null = null
  return {
    /** `ready` is whether a trusted click on a Start control had minted the grant. */
    note(ready: boolean): boolean {
      last = ready ? null : 'no-gesture'
      return ready
    },
    last: (): MeetingStartDenial | null => last
  }
}
