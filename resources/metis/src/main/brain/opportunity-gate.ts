import type { Settings } from '@shared/ipc'
import type { MeetingExtraction } from '@shared/brain'
import { runOpportunityPass, type OpportunityPort } from './opportunity-pass'
import { readBrainRetentionPolicy } from './retention-stage'

/** The opportunity second pass under the effective brain policy: a switched-off pass writes no opportunity block. */
export function runGatedOpportunityPass(
  s: Settings,
  port: OpportunityPort,
  x: MeetingExtraction,
  md: string,
  windows: readonly string[]
): Promise<MeetingExtraction> {
  return runOpportunityPass({ ...port, enabled: readBrainRetentionPolicy(s).opportunityPass }, x, md, windows)
}
