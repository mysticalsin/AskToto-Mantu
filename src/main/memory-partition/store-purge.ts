/** Told when the brain store is wiped (delete all history, erase my data, rebuild), so derived memory is dropped. */
const listeners = new Set<() => void>()

export function onStorePurge(listener: () => void): void {
  listeners.add(listener)
}

export function emitStorePurge(): void {
  for (const listener of listeners) listener()
}
