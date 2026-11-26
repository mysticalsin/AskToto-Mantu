import { exportMarkdown } from '../pipeline/markdown'
import { computeMetrics } from '../pipeline/metrics'
import { buildNotes } from '../pipeline/notes'
import { FakeSummarizer } from '../fake/fake-transcriber'
import type { World } from './scenario-kit'
import type { MeetingGap } from '../pipeline/markdown'

/** What the summary worker does at meeting end, run against the in-memory lease store. */
export async function summarize(w: World, gaps: MeetingGap[] = []) {
  const segments = w.lease.chunksFor(w.config.meetingKey)
  const roster = w.provider.rosterSnapshot()
  const notes = await buildNotes(new FakeSummarizer(), segments, roster)
  const metrics = computeMetrics(segments)
  const markdown = exportMarkdown({ title: 'Launch sync', startedAt: 0, notes, segments, gaps, metrics })
  return { segments, roster, notes, metrics, markdown }
}
