import type { IpcMain } from 'electron'
import { z } from 'zod'
import { COACH_WINDOW_MAX_LINES } from '@shared/live-coach/analysis'
import type { AuthorizeSender, SenderEventLike } from './sender-auth'

export type ShareSignal = 'sharing' | 'none' | 'unknown'

export interface QaLine {
  speaker: 'you' | 'them'
  text: string
  t: number
}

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

/** Channels the harness owns. All of them require the owner and the main window's top frame. */
export const QA_CHANNELS = {
  feed: 'live-coach-qa:feed',
  seed: 'live-coach-qa:seed',
  share: 'live-coach-qa:share',
  state: 'live-coach-qa:state'
} as const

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
  ipcMain.handle(QA_CHANNELS.state, guarded('live-coach-qa.state', () => controls.state()) as never)
}
