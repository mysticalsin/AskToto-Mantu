import { apiKeyTail } from '@shared/api-key-shape'
import { PROVIDER_IDS } from '@shared/providers'
import { getApiKey } from './store'

/** Last four characters of each saved key. The secret itself never leaves this function. */
export function keyTailMap(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const id of PROVIDER_IDS) {
    let secret = ''
    try {
      secret = getApiKey(id)
    } catch {
      secret = ''
    }
    const tail = apiKeyTail(secret)
    if (tail) out[id] = tail
  }
  return out
}
