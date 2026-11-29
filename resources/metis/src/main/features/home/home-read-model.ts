/**
 * What Home shows, composed in main from state main already owns (G51): the G50 workspace state (selection, read and
 * unread, pins, archive), the G48 assistants and three role state cues. Nothing here is stored and nothing is guessed:
 * a source that cannot be read is reported as such (a refusal, `assistantsAvailable: false`, a role with no name).
 */
import type { ListResult as AssistantListResult } from '@shared/assistants'
import type { GetResult } from '@shared/conversation-workspace'
import { HomeSnapshotSchema, type HomeAssistant, type HomeCues, type HomeSnapshot } from '@shared/home'
import type { QuietMode, QuietPolicy } from '@shared/quiet-mode-settings'

export interface HomeReadModelDeps {
  requireAuth(): boolean
  workspace: { get(): Promise<GetResult> }
  assistants: { list(): Promise<AssistantListResult> }
  /** The `mode` setting: the role Métis plays now. Null when settings cannot be read. */
  mode(): string | null
  quietMode(): QuietMode
  /** The quiet policy in force now, or null when it cannot be evaluated. */
  quietPolicy(): QuietPolicy | null
  /** Whether a screen share can be seen. Unknown is not the same as a share that will end. */
  screenShare(): { state: 'unknown' | 'sharing' | 'not-sharing' }
  /** True while main holds a live listening session (a meeting is recording). */
  listening(): boolean
}

const SYSTEM_ID = /^[A-Za-z0-9_-]{1,64}$/

/** The three cues, each from its own source. A failed read degrades only its own cue. */
export function readHomeCues(deps: HomeReadModelDeps, assistants: readonly HomeAssistant[] | null): HomeCues {
  let mode: string | null = null
  try {
    mode = deps.mode()
  } catch {
    mode = null
  }
  const role =
    mode && SYSTEM_ID.test(mode)
      ? {
          assistantId: `sys-${mode}`,
          name: assistants?.find((a) => a.assistantId === `sys-${mode}`)?.name ?? null
        }
      : null
  let meeting: HomeCues['meeting'] = 'idle'
  try {
    meeting = deps.listening() ? 'recording' : 'idle'
  } catch {
    meeting = 'idle'
  }
  let quietMode: QuietMode = 'calls-and-screen-sharing'
  let active = false
  let share: 'unknown' | 'sharing' | 'not-sharing' = 'unknown'
  try {
    quietMode = deps.quietMode()
    const policy = deps.quietPolicy()
    active = policy ? Object.values(policy).some((action) => action !== 'allow') : false
  } catch {
    active = false
  }
  try {
    share = deps.screenShare().state
  } catch {
    share = 'unknown'
  }
  return { role, meeting, quiet: { mode: quietMode, active, share } }
}

function toHomeAssistants(result: AssistantListResult): HomeAssistant[] | null {
  if (!result.ok) return null
  // Instructions never leave main for Home: Home shows names and roles only.
  return result.assistants.map((a) => ({
    assistantId: a.assistantId,
    name: a.name,
    base: a.base,
    system: a.system,
    archived: a.archived
  }))
}

/** One snapshot of everything Home shows, validated against the contract before it leaves main. */
export async function readHomeSnapshot(deps: HomeReadModelDeps): Promise<HomeSnapshot> {
  if (!deps.requireAuth()) return { ok: false, reason: 'signed-out' }
  let workspace: GetResult
  try {
    workspace = await deps.workspace.get()
  } catch {
    return { ok: false, reason: 'unavailable' }
  }
  if (!workspace.ok) return workspace
  let assistants: HomeAssistant[] | null = null
  try {
    assistants = toHomeAssistants(await deps.assistants.list())
  } catch {
    assistants = null
  }
  const snapshot = {
    ok: true as const,
    workspace,
    assistantsAvailable: assistants !== null,
    assistants: assistants ?? [],
    cues: readHomeCues(deps, assistants)
  }
  const parsed = HomeSnapshotSchema.safeParse(snapshot)
  return parsed.success ? parsed.data : { ok: false, reason: 'unavailable' }
}
