/**
 * The Home window contract (Métis 2.12 G51, CAP-27) shared by main, the Home preload and the Home renderer.
 *
 * Home is the one place that composes the workspace state main already owns (G50 selection, read and unread, pins,
 * archive, search), the owner's assistants (G48) and their conversations (G49), plus three role state cues: the role
 * Métis is playing now, whether a meeting is recording, and whether quiet mode is holding output back. Every entry point
 * (the notch peek, the Dock while Home is open, the global shortcut, the tray) opens the same window, so every entry
 * point shows the same main-owned selection and unread state.
 *
 * Trust: Home is not a second overlay. Its own preload reaches only the `home:*` channels below, each checked against
 * the Home window's top frame in main; the overlay may only ask main to open Home. Channels live here, not in ipc.ts.
 */
import { z } from 'zod'
import { AssistantIdSchema } from './assistants'
import { GetResultSchema } from './conversation-workspace'
import { RefusalSchema } from './conversations'
import { QuietModeSchema } from './quiet-mode-settings'

export const HOME_IPC = {
  /** Overlay to main: open (or focus) Home. The only Home channel the overlay may call. */
  open: 'home:open',
  /** Home to main. */
  snapshot: 'home:snapshot',
  select: 'home:select',
  markRead: 'home:markRead',
  markUnread: 'home:markUnread',
  setArchived: 'home:setArchived',
  setPinned: 'home:setPinned',
  search: 'home:search',
  history: 'home:history',
  /** Main to Home: something Home shows changed; Home reads a fresh snapshot. Carries no payload. */
  changed: 'home:changed'
} as const

/** The channels the Home preload may invoke (everything but the overlay's `open` and the main-to-Home push). */
export const HOME_WINDOW_CHANNELS = [
  HOME_IPC.snapshot,
  HOME_IPC.select,
  HOME_IPC.markRead,
  HOME_IPC.markUnread,
  HOME_IPC.setArchived,
  HOME_IPC.setPinned,
  HOME_IPC.search,
  HOME_IPC.history
] as const

/** Must equal the window's title literal in src/main/windows/home-window.ts (held by a test). */
export const HOME_WINDOW_TITLE = 'Métis Home'

/** How Home was reached. Recorded as a content-free audit token only. */
export const HOME_OPEN_REASONS = ['notch', 'shortcut', 'tray', 'dock'] as const
export type HomeOpenReason = (typeof HOME_OPEN_REASONS)[number]

export const HomeAssistantSchema = z
  .object({
    assistantId: AssistantIdSchema,
    name: z.string().min(1).max(60),
    /** A built-in or custom mode id. */
    base: z.string().min(1).max(64),
    system: z.boolean(),
    archived: z.boolean()
  })
  .strict()
export type HomeAssistant = z.infer<typeof HomeAssistantSchema>

/**
 * The role state cues, each read from main's own state at snapshot time:
 * - `role`: the mode Métis plays now (the `mode` setting), as the system assistant that mode is. `name` is null when the
 *   assistant list could not be read, so the cue never invents a name.
 * - `meeting`: `recording` while main holds a live listening session, else `idle`.
 * - `quiet`: the quiet-mode setting and whether the quiet policy is holding any output back right now.
 */
export const HomeCuesSchema = z
  .object({
    role: z
      .object({ assistantId: AssistantIdSchema, name: z.string().min(1).max(60).nullable() })
      .strict()
      .nullable(),
    meeting: z.enum(['recording', 'idle']),
    quiet: z
      .object({
        mode: QuietModeSchema,
        active: z.boolean(),
        /** What this computer knows about a screen share. Unknown stays a possible share. */
        share: z.enum(['unknown', 'sharing', 'not-sharing']).default('unknown')
      })
      .strict()
  })
  .strict()
export type HomeCues = z.infer<typeof HomeCuesSchema>

const WorkspaceOkSchema = GetResultSchema.options[0]

export const HomeSnapshotSchema = z.union([
  z
    .object({
      ok: z.literal(true),
      workspace: WorkspaceOkSchema,
      /** False when the assistant list could not be read: names fall back to the role, never to a guess. */
      assistantsAvailable: z.boolean(),
      assistants: z.array(HomeAssistantSchema).max(400),
      cues: HomeCuesSchema
    })
    .strict(),
  RefusalSchema
])
export type HomeSnapshot = z.infer<typeof HomeSnapshotSchema>
export type HomeSnapshotOk = Extract<HomeSnapshot, { ok: true }>

export const HomeSnapshotRequestSchema = z.undefined()
