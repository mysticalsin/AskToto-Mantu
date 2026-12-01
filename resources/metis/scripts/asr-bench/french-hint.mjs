/** French bench clips use an id prefix. Code-switch clips stay unpinned. */
export function benchFrenchHint(id) {
  if (typeof id !== 'string' || id.length === 0 || id.length > 64) return undefined
  return id.startsWith('fr-') ? 'fr' : undefined
}
