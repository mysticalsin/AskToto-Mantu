/** Presence only. Callers never receive the key string. */
type Probe = (provider: string) => boolean

let probe: Probe = () => false

export function setKeyPresence(next: Probe): void {
  probe = next
}

export function hasSavedKey(provider: string): boolean {
  return probe(provider) === true
}
