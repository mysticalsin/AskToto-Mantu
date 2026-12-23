/**
 * What a settings snapshot was worked out from, kept beside the object so it never reaches disk or the renderer.
 * Dependency free, so the ask router can read it.
 */
const unreadable = new WeakSet<object>()
const pickedUnder = new WeakMap<object, unknown>()

/** The saved file could not be read: its provider is unknown, so no other vendor may stand in for it. */
export const markUnreadable = (settings: object): void => void unreadable.add(settings)
export const isFromUnreadableSettings = (settings: object): boolean => unreadable.has(settings)

/** Neither the person nor the policy named a provider; `policy` is the fleet policy the pick was made under. */
export const markNeverChosen = (settings: object, policy: unknown): void => void pickedUnder.set(settings, policy)
export const providerWasNeverChosen = (settings: object): boolean => pickedUnder.has(settings)
export const pickIsStale = (settings: object, policy: unknown): boolean =>
  pickedUnder.has(settings) && pickedUnder.get(settings) !== policy
