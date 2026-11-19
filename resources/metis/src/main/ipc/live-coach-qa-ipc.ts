import type { IpcMain } from 'electron'
import { z } from 'zod'
import { COACH_WINDOW_MAX_LINES } from '@shared/live-coach/analysis'
import { QA_CHANNELS, type QaLine, type ShareSignal } from '@shared/live-coach/qa'
import type { AuthorizeSender, SenderEventLike } from './sender-auth'

export { QA_CHANNELS }
export type { QaLine, ShareSignal }

export interface QaHarnessState {
  lines: readonly QaLine[]
  seeded: boolean
  share: ShareSignal
}

/** What the harness channels drive. The state behind it lives in the harness module. */
export interface QaControls {
  feedTranscript(lines: readonly QaLine[]): void
  seedBrain(fixture: Record<string, unknown>): void
  setShareSignal(signal: ShareSignal): void
  state(): QaHarnessState
}

const FeedSchema = z
  .array(z.object({ speaker: z.enum(['you', 'them']), text: z.string().max(600), t: z.number() }).strict())
  .max(COACH_WINDOW_MAX_LINES)
const ShareSchema = z.enum(['sharing', 'none', 'unknown'])
const SeedSchema = z.record(z.string().max(80), z.unknown())

/** Registers the `live-coach-qa:*` channels. Only the harness module calls this, and only in an unpackaged flagged run. */
export function registerLiveCoachQaIpc(deps: {
  ipcMain: Pick<IpcMain, 'handle'>
  authorizeSender: AuthorizeSender
  requireAuth(): boolean
  controls: QaControls
}): void {
  const { ipcMain, authorizeSender, requireAuth, controls } = deps
  const guarded =
    <A extends unknown[], R>(surface: string, fn: (...args: A) => R) =>
    (event: unknown, ...args: A): R | { ok: false } => {
      authorizeSender(event as SenderEventLike, { surface, requireOwner: true, allowedFrames: 'main-window-top' })
      return requireAuth() ? fn(...args) : { ok: false }
    }
  ipcMain.handle(
    QA_CHANNELS.feed,
    guarded('live-coach-qa.feed', (raw: unknown) => {
      const parsed = FeedSchema.safeParse(raw)
      if (!parsed.success) return { ok: false }
      controls.feedTranscript(parsed.data)
      return { ok: true }
    }) as never
  )
  ipcMain.handle(
    QA_CHANNELS.seed,
    guarded('live-coach-qa.seed', (raw: unknown) => {
      const parsed = SeedSchema.safeParse(raw)
      if (!parsed.success) return { ok: false }
      controls.seedBrain(parsed.data)
      return { ok: true }
    }) as never
  )
  ipcMain.handle(
    QA_CHANNELS.share,
    guarded('live-coach-qa.share', (raw: unknown) => {
      const parsed = ShareSchema.safeParse(raw)
      if (!parsed.success) return { ok: false }
      controls.setShareSignal(parsed.data)
      return { ok: true }
    }) as never
  )
  // The preload bridge asks this once: a yes is the only thing that makes the dev bridge appear in the page.
  ipcMain.handle(QA_CHANNELS.enabled, guarded('live-coach-qa.enabled', () => ({ ok: true })) as never)
  ipcMain.handle(QA_CHANNELS.state, guarded('live-coach-qa.state', () => controls.state()) as never)
}
