import type { JSX } from 'react'
import type { DustAgent } from '@shared/ipc'
import type { DustSignInState, DustWorkspace } from '../../dust-signin/dust-sign-in-flow'
import { AgentPicker } from '../AgentPicker'
import type { DustConnectionStatus } from './dust-connection-status'

const signInClass =
  'no-drag cl-focus rounded-[8px] bg-[var(--cl-primary)] px-3 py-1.5 text-[12px] font-medium text-white'
const quietClass = [
  'no-drag cl-focus rounded-[8px] border border-[var(--cl-input)]',
  'px-3 py-1.5 text-[12px] text-[color:var(--cl-foreground)]'
].join(' ')

export interface DustConnectionViewProps {
  status: DustConnectionStatus
  phase: DustSignInState
  agents: DustAgent[] | null
  agentsLoading: boolean
  agentsError: string | null
  agentId: string
  agentsLocked: boolean
  signOutError: string | null
  onSignIn: () => void
  onCancel: () => void
  onChoose: (workspace: DustWorkspace) => void
  onSignOut: () => void
  onAgent: (id: string) => void
}

function alertLine(text: string): JSX.Element {
  return (
    <p role="alert" className="text-[12px] text-[color:var(--cl-destructive,var(--cl-foreground))]">
      {text}
    </p>
  )
}

function flowView(props: DustConnectionViewProps): JSX.Element | null {
  const { phase } = props
  if (phase.phase === 'starting') return <p>Opening Dust in your browser.</p>
  if (phase.phase === 'waiting') {
    return (
      <div className="flex flex-col gap-2">
        <p>Finish signing in to Dust in your browser.</p>
        <p aria-label="Confirmation code" className="font-medium">
          {phase.userCode}
        </p>
        {phase.verificationUri ? (
          <p className="m-0 break-all text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
            If the browser did not open the page, copy this address: {phase.verificationUri}
          </p>
        ) : null}
        <button type="button" className={quietClass} onClick={props.onCancel}>
          Cancel
        </button>
      </div>
    )
  }
  if (phase.phase === 'choosing') {
    if (phase.workspaces.length === 0) {
      return alertLine('This Dust account has no workspace Métis can use. Try again.')
    }
    return (
      <div className="flex flex-col gap-2">
        <p>Which Dust workspace should Métis use?</p>
        {phase.workspaces.map((workspace) => (
          <button key={workspace.sId} type="button" className={signInClass} onClick={() => props.onChoose(workspace)}>
            {workspace.name}
          </button>
        ))}
      </div>
    )
  }
  if (phase.phase === 'finishing') return <p>Connecting to Dust.</p>
  if (phase.phase === 'error') {
    return (
      <div className="flex flex-col gap-2">
        {alertLine(phase.message)}
        <button type="button" className={signInClass} onClick={props.onSignIn}>
          Try again
        </button>
      </div>
    )
  }
  return null
}

function agentField(props: DustConnectionViewProps): JSX.Element {
  return (
    <AgentPicker
      label="Agent"
      value={props.agentId}
      agents={props.agents}
      loading={props.agentsLoading}
      err={null}
      onSelect={props.onAgent}
      placeholder="Pick an agent"
      disabled={props.agentsLocked}
    />
  )
}

function statusView(props: DustConnectionViewProps): JSX.Element {
  const { status } = props
  if (status.kind === 'blocked') return <p>{status.message}</p>
  if (status.kind === 'needs-agent') {
    return (
      <div className="flex flex-col gap-2">
        <p>Pick an agent</p>
        {props.agentsError ? alertLine(props.agentsError) : null}
        {agentField(props)}
      </div>
    )
  }
  if (status.kind === 'connected') {
    return (
      <div className="flex flex-col gap-2">
        <p role="status">Connected</p>
        {props.agentsError ? alertLine(props.agentsError) : null}
        {props.signOutError ? alertLine(props.signOutError) : null}
        {agentField(props)}
        <button type="button" className={quietClass} onClick={props.onSignOut}>
          Sign out
        </button>
      </div>
    )
  }
  if (props.phase.phase === 'done' && !props.signOutError) return <p role="status">Signed in to Dust.</p>
  return (
    <div className="flex flex-col gap-2">
      {props.signOutError ? alertLine(props.signOutError) : null}
      <p className="m-0 text-[12px] text-[color:var(--cl-muted-foreground)]">
        Same sign-in as Settings → AI. This opens Dust in your browser.
      </p>
      <button type="button" className={signInClass} onClick={props.onSignIn}>
        Sign in to Dust
      </button>
    </div>
  )
}

/** What the Dust connection row shows. No hooks, so settings tests can call it directly. */
export function DustConnectionView(props: DustConnectionViewProps): JSX.Element {
  if (props.status.kind === 'blocked') return <div className="flex flex-col gap-2">{statusView(props)}</div>
  const flow = flowView(props)
  const keep = props.status.kind === 'connected' || props.status.kind === 'needs-agent'
  if (flow && !keep) return <div className="flex flex-col gap-2">{flow}</div>
  return (
    <div className="flex flex-col gap-2">
      {flow}
      {statusView(props)}
    </div>
  )
}
