/**
 * dust-sign-in-flow.ts — the one Dust sign-in flow behind first run, the Ask path and Settings (feature 003, US1).
 *
 * It drives main's native device flow (main/dust-oauth.ts through dustLoginBegin / dustLoginPoll /
 * dustLoginPickWorkspace). Main opens Dust's page in the browser and keeps the device code and tokens; this only
 * sees the user code, the workspace list and results. The managed Dust CLI install runs in the background and never
 * fails sign-in (FR-004): only Spotlight Ref needs the CLI. The workspace is chosen automatically when the saved
 * (or IT policy) workspace is in the list or there is only one (FR-005).
 */

export interface DustWorkspace {
  sId: string
  name: string
  role?: string
}

export type DustSignInState =
  | { phase: 'idle' }
  | { phase: 'starting' }
  | { phase: 'waiting'; userCode: string; verificationUri: string | null }
  | { phase: 'choosing'; workspaces: DustWorkspace[] }
  | { phase: 'finishing' }
  | { phase: 'done'; workspaceName: string }
  | { phase: 'error'; message: string }

export interface DustSignInDeps {
  begin(): Promise<{ ok: boolean; error?: string; userCode?: string; verificationUri?: string; expiresInSec?: number; intervalSec?: number }>
  poll(): Promise<{ status: string; error?: string; workspaces?: DustWorkspace[] }>
  pick(workspaceId: string): Promise<{ ok: boolean; error?: string }>
  /** Background managed-CLI install; its result is ignored by sign-in. */
  installCli(): Promise<unknown>
  /** Makes Dust the active provider unless IT locks the provider; re-reads settings either way. */
  useDust(): Promise<void>
  /** Saved or IT-policy workspace id ('' when none). */
  preferredWorkspaceId(): string
  now(): number
  wait(ms: number): Promise<void>
}

/** The workspace to use without asking, or null when the user has to choose. */
export function autoPickDustWorkspace(workspaces: readonly DustWorkspace[], preferredId: string): DustWorkspace | null {
  const preferred = preferredId.trim()
  if (preferred) {
    const match = workspaces.find((w) => w.sId === preferred)
    if (match) return match
  }
  return workspaces.length === 1 ? workspaces[0]! : null
}

/** Plain-words versions of main's sign-in errors (DESIGN.md: one sentence, no codes). */
export function friendlyDustSignInError(raw: string | undefined): string {
  const text = (raw ?? '').trim()
  if (/HTTP \d|fetch|network|ENOTFOUND|ECONN|reach/i.test(text)) return "Can't reach Dust right now. Check your connection and try again."
  if (/expired/i.test(text)) return 'The sign-in timed out. Try again.'
  if (/Mantu account/i.test(text)) return 'Sign in with your Mantu account first.'
  if (!text) return "Dust sign-in didn't finish. Try again."
  return text.endsWith('.') ? text : `${text}.`
}

const DEFAULT_EXPIRY_SEC = 300

export class DustSignInFlow {
  private state: DustSignInState = { phase: 'idle' }
  private readonly listeners = new Set<(s: DustSignInState) => void>()
  private run = 0

  constructor(private readonly deps: DustSignInDeps) {}

  get current(): DustSignInState {
    return this.state
  }

  subscribe(listener: (s: DustSignInState) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Start (or restart) sign-in. A newer start or cancel makes every older run stop at its next step. */
  async start(): Promise<void> {
    const run = ++this.run
    this.set({ phase: 'starting' })
    void Promise.resolve()
      .then(() => this.deps.installCli())
      .catch(() => {})
    let begun: Awaited<ReturnType<DustSignInDeps['begin']>>
    try {
      begun = await this.deps.begin()
    } catch (error) {
      if (run === this.run) this.fail(error instanceof Error ? error.message : undefined)
      return
    }
    if (run !== this.run) return
    if (!begun.ok || !begun.userCode) return this.fail(begun.error)
    this.set({ phase: 'waiting', userCode: begun.userCode, verificationUri: begun.verificationUri ?? null })
    const expiresAt = this.deps.now() + (begun.expiresInSec || DEFAULT_EXPIRY_SEC) * 1000
    let interval = Math.max(1, begun.intervalSec || 5)
    for (;;) {
      await this.deps.wait(interval * 1000)
      if (run !== this.run) return
      if (this.deps.now() > expiresAt) return this.fail('expired')
      let polled: Awaited<ReturnType<DustSignInDeps['poll']>>
      try {
        polled = await this.deps.poll()
      } catch (error) {
        if (run === this.run) this.fail(error instanceof Error ? error.message : undefined)
        return
      }
      if (run !== this.run) return
      if (polled.status === 'pending') continue
      if (polled.status === 'slow_down') {
        interval += 5
        continue
      }
      if (polled.status !== 'ok') return this.fail(polled.status === 'expired' ? 'expired' : polled.error)
      const workspaces = polled.workspaces ?? []
      if (workspaces.length === 0) return this.fail('This Dust account has no workspace Métis can use')
      const auto = autoPickDustWorkspace(workspaces, this.deps.preferredWorkspaceId())
      if (auto) return this.finish(run, auto)
      this.set({ phase: 'choosing', workspaces })
      return
    }
  }

  /** The user picked a workspace from the list. */
  async choose(workspace: DustWorkspace): Promise<void> {
    if (this.state.phase !== 'choosing') return
    await this.finish(this.run, workspace)
  }

  cancel(): void {
    this.run++
    this.set({ phase: 'idle' })
  }

  private async finish(run: number, workspace: DustWorkspace): Promise<void> {
    this.set({ phase: 'finishing' })
    let picked: { ok: boolean; error?: string }
    try {
      picked = await this.deps.pick(workspace.sId)
      if (run !== this.run) return
      if (!picked.ok) return this.fail(picked.error)
      await this.deps.useDust()
    } catch (error) {
      if (run === this.run) this.fail(error instanceof Error ? error.message : undefined)
      return
    }
    if (run !== this.run) return
    this.set({ phase: 'done', workspaceName: workspace.name })
  }

  private fail(raw: string | undefined): void {
    this.set({ phase: 'error', message: friendlyDustSignInError(raw) })
  }

  private set(next: DustSignInState): void {
    this.state = next
    for (const listener of this.listeners) listener(next)
  }
}
