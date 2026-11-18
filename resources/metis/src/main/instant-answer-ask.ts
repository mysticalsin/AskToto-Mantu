/** instant-answer-ask.ts: the ask handler's seam for exact arithmetic (seam: always declines). */
import type { AskStart } from '@shared/ipc'
import type { ProviderId } from '@shared/providers'

export interface InstantAskDeps {
  audit(event: 'ask.instant', detail: { ms: number }): void
  firstVisible(id: string): void
  now?(): number
}

export function answerInstantly(
  _req: AskStart,
  _turn: { send(channel: string, payload: unknown): boolean },
  _provider: ProviderId,
  _deps?: InstantAskDeps
): boolean {
  return false
}
