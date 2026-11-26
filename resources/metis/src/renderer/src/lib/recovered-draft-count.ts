import { type Dispatch, type SetStateAction, useEffect, useRef, useState } from 'react'

/**
 * The renderer half of the recovered-draft count (main half: src/main/recovered-draft-count.ts).
 *
 * `recoveredDraftOwnerKey` is the renderer's one owner identity (the signed-in state, the active profile and the
 * account): every per-owner store this renderer holds is bound to it, this count and the Ask conversation memory
 * alike. When the owner changes, the count is cleared and the revision floor is reset, so a snapshot published for
 * the previous owner can never reappear. Within one owner, a snapshot is applied only when its revision is at least
 * the last one applied, so a slow snapshot query cannot overwrite a newer push.
 */

export interface RecoveredDraftSnapshot {
  count: number
  revision: number
}

export function recoveredDraftOwnerKey(
  signedIn: boolean | undefined,
  profileName: string | undefined,
  email?: string
): string {
  return `${signedIn === true ? 'signed-in' : 'signed-out'}:${profileName ?? ''}:${email ?? ''}`
}

/**
 * The owner key App binds every per-owner store to, or null while auth status or settings are still loading at
 * boot: no store binds to a placeholder owner and rebinds as each half lands.
 */
export function rendererOwnerKey(
  status: { signedIn: boolean; email?: string } | null,
  settings: { profile?: { name?: string } | null } | null
): string | null {
  if (status === null || settings === null) return null
  return recoveredDraftOwnerKey(status?.signedIn, settings?.profile?.name, status?.email)
}

export class RecoveredDraftCountGate {
  #owner: string | null = null
  #revision = -1

  /** Binds the current owner. Returns true when it replaced a different owner, so the caller clears its count. */
  bindOwner(owner: string): boolean {
    const changed = this.#owner !== null && this.#owner !== owner
    if (changed) this.#revision = -1
    this.#owner = owner
    return changed
  }

  /** True when the snapshot is well formed and not older than the last applied revision; it is then applied. */
  accept({ count, revision }: RecoveredDraftSnapshot): boolean {
    if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(revision) || revision < this.#revision) {
      return false
    }
    this.#revision = revision
    return true
  }
}

/**
 * Subscribes to pushed counts and queries the authenticated snapshot once per owner binding; nothing is bound while
 * the owner is unknown.
 */
export function useRecoveredDraftCount(owner: string | null): [number, Dispatch<SetStateAction<number>>] {
  const [count, setCount] = useState(0)
  const gateRef = useRef<RecoveredDraftCountGate | null>(null)
  if (gateRef.current === null) gateRef.current = new RecoveredDraftCountGate()

  useEffect(() => {
    if (owner === null) return
    let active = true
    const gate = gateRef.current as RecoveredDraftCountGate
    if (gate.bindOwner(owner)) setCount(0)
    const acceptCount = (snapshot: RecoveredDraftSnapshot): void => {
      if (active && gate.accept(snapshot)) setCount(snapshot.count)
    }
    const unsubscribe = window.toto.onTranscriptsRecovered(acceptCount)
    void window.toto
      .recoveredDraftCount()
      .then(acceptCount)
      .catch(() => {})
    return () => {
      active = false
      unsubscribe()
    }
  }, [owner])

  return [count, setCount]
}
