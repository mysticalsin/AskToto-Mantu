/**
 * A saved chat in the meetings folder is a copy of a sealed conversation. Deleting the copy alone would bring the
 * chat back at the next History, so the original is removed first. No import of the copy pass: the meetings folder
 * helpers call this.
 */
import { withoutMark } from '../../memory-partition/item-owner'

const ASK_FILE = /^ask-(c_[0-9a-f]{32})\.md$/

let remover: ((conversationId: string) => Promise<boolean>) | null = null

export function installAskRemover(next: typeof remover): void {
  remover = next
}

/** False when `fileName` is a saved chat whose original could not be removed. */
export async function removeAskOriginal(fileName: string): Promise<boolean> {
  const id = ASK_FILE.exec(withoutMark(fileName))?.[1]
  return !id || !remover || remover(id)
}
