/**
 * What was made on this computer without a sign-in is kept under the keys of the local single user. The account that
 * takes over the existing data (partition `legacy`, granted by the partition ledger) takes that over too. Every place
 * that compares an owner asks here, so none of them decides this on its own.
 */
export interface OwnerKeys {
  ownerKey: string
  tenantKey: string
}

let localKeys: (() => OwnerKeys | null) | null = null

/** The owner-session authority's wiring: the two keys of the local single user, or null before the salt has loaded. */
export function configureLocalOwner(source: (() => OwnerKeys | null) | null): void {
  localKeys = source
}

/**
 * The local single user's keys, for the holder of the existing data: the partition in force is `legacy` and the owner
 * in force is somebody else. Null for every other account, while signed out, and without a sign-in.
 */
export function formerLocalOwner(partitionId: string | null, ownerKey: string | null): OwnerKeys | null {
  if (partitionId !== 'legacy' || !ownerKey) return null
  const local = localKeys?.() ?? null
  return local && local.ownerKey !== ownerKey ? local : null
}

const madeBy = (value: object, owner: OwnerKeys): boolean =>
  'ownerKey' in value &&
  'tenantKey' in value &&
  value.ownerKey === owner.ownerKey &&
  value.tenantKey === owner.tenantKey

/**
 * A stored document as the holder of the existing data reads it: one the local single user made comes back with the
 * keys in force, on itself and on every record inside it, so the next write stores it as theirs. Any other document
 * comes back unchanged, and the caller's own check refuses it.
 */
export function takeOverLocalOwner(doc: unknown, scope: OwnerKeys & { partitionId: string }): unknown {
  const former = formerLocalOwner(scope.partitionId, scope.ownerKey)
  if (!former || !doc || typeof doc !== 'object' || !madeBy(doc, former)) return doc
  const rekey = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(rekey)
    if (!value || typeof value !== 'object') return value
    const copy = Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, rekey(inner)]))
    return madeBy(copy, former) ? { ...copy, ownerKey: scope.ownerKey, tenantKey: scope.tenantKey } : copy
  }
  return rekey(doc)
}
