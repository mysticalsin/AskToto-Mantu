import { auditTeamsRoster } from '../../logger'

/** Counts only. The audit literal is in logger.ts, which the coverage scan already tracks. */
export function audit(count: number): void {
  auditTeamsRoster(count)
}
