import { useEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  CircleCheck,
  Cpu,
  ExternalLink,
  FileText,
  FolderOpen,
  Link2,
  Lock,
  Network,
  RefreshCw,
  Timer
} from 'lucide-react'
import type { GraphStatus, MeetingSummary, PublicSettings } from '@shared/ipc'
import { HISTORY_LABEL } from '@shared/meeting-labels'
import type { BrainStructureView } from '@shared/brain-structure'
import {
  brainLineAfterAction,
  brainLineAfterRead,
  brainLineAfterReadFailure,
  brainPollCurrent,
  layoutRemember,
  layoutSnapshot,
  shouldApplyBrainStatus
} from './brain-layout-status'
import { timeSavedFromTotals } from '@shared/time-saved'
import { wikiPublishDisclosure } from '@shared/wiki-publish-disclosure'
import { MantuMark } from '../../components/MantuMark'
import { LocalToolsSection } from './LocalToolsSection'
import { openGraphMessage } from '../../lib/open-outcome-copy'
import { TimeSavedView } from '../../components/TimeSavedView'
import { AgentStatus, InlineOrb } from '../../components/AgentStatus'
import { ExpandableSection, Section } from '../../ui/Section'
import { ToggleRow } from '../../ui/Toggle'
import { ctl } from '../../ui/ctl'
import { activePillStyle } from './ProductConnections'
import { BrainConnectionsSection } from './BrainConnectionsSection'
import { OpenClaudeFolderButton } from './OpenClaudeFolderButton'

/**
 * Mantu Intelligence tab — everything "what my meetings know" in one place: the Intelligence dashboard
 * (graphs), the knowledge-graph builder, and the recent meetings history with follow-up entry points.
 * Navigation is delegated to the parent (BrainView / History / a meeting's Review are top-level views).
 */
/**
 * Time saved — the durable lifetime figure, plus the transparent assumption editor. The estimate is
 * recomputed live as the user drags the sliders, so the number is visibly THEIRS: they can see exactly
 * what write-up-per-meeting assumption produces it. Honest by construction — an "≈", the word "estimate",
 * and every input on screen. A managed/locked `timeSaved` key disables the editor (org policy wins), like
 * every other locked setting.
 */
export function TimeSavedSettings({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
}): JSX.Element {
  const a = settings.timeSaved
  const saved = timeSavedFromTotals(settings.usageStats, a)
  const locked = settings.managedKeys?.includes('timeSaved') ?? false
  const setAssumption = (next: Partial<typeof a>): void => patch({ timeSaved: { ...a, ...next } })
  const NumberRow = ({
    label,
    value,
    min,
    max,
    step,
    suffix,
    onChange
  }: {
    label: string
    value: number
    min: number
    max: number
    step: number
    suffix: string
    onChange: (v: number) => void
  }): JSX.Element => (
    <label className="flex items-center justify-between gap-3 py-1">
      <span className="text-[12px] text-[color:var(--cl-foreground)]">{label}</span>
      <span className="flex items-center gap-2">
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={locked}
          onChange={(e) => onChange(Number(e.target.value))}
          className="no-drag h-1 w-32 cursor-pointer accent-[var(--cl-primary)] disabled:cursor-not-allowed"
        />
        <span className="w-14 shrink-0 text-right text-[12px] tabular-nums text-[color:var(--cl-muted-foreground)]">
          {value}
          {suffix}
        </span>
      </span>
    </label>
  )
  return (
    <Section title="Time saved" icon={Timer}>
      <TimeSavedView meetingWriteupMinutes={saved.savedMinutes} meetingCount={saved.meetings} />
      <div className="cl-card px-3.5 py-3">
        <div className="mb-2 text-[11px] font-medium uppercase tracking-wide text-[color:var(--cl-muted-foreground)]">
          Meeting-note assumption
        </div>
        {saved.meetings === 0 ? (
          <div className="text-[12px] text-[color:var(--cl-muted-foreground)]">
            Summarize your first meeting and the write-up estimate shows up here.
          </div>
        ) : (
          <>
            <div className="flex flex-col gap-0.5">
              <NumberRow
                label="Write-up time, as % of the meeting"
                value={Math.round(a.writeupRatio * 100)}
                min={0}
                max={60}
                step={5}
                suffix="%"
                onChange={(v) => setAssumption({ writeupRatio: v / 100 })}
              />
              <NumberRow
                label="Minimum credited per meeting"
                value={a.floorMin}
                min={0}
                max={30}
                step={1}
                suffix=" min"
                onChange={(v) => setAssumption({ floorMin: v })}
              />
              <NumberRow
                label="Maximum credited per meeting"
                value={a.capMin}
                min={5}
                max={90}
                step={5}
                suffix=" min"
                onChange={(v) => setAssumption({ capMin: v })}
              />
            </div>
            <div className="mt-2 text-[11px] text-[color:var(--cl-muted-foreground)]">
              Currently crediting ~{saved.perMeetingAvgMin} min of write-up avoided per meeting. This is an estimate,
              not a measured figure.{locked ? ' Managed by your organization.' : ''}
            </div>
          </>
        )}
      </div>
    </Section>
  )
}

export type IntelligenceTabSection = 'all' | 'intelligence' | 'connections'

export function IntelligenceTab({
  settings,
  patch,
  section = 'all',
  clearKey: _clearKey = async () => {},
  refreshSettings: _refreshSettings = async () => {},
  onOpenIntelligence,
  onOpenHistory,
  onOpenMeeting
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
  section?: IntelligenceTabSection
  clearKey?: (provider: 'dust') => Promise<void>
  refreshSettings?: () => Promise<void>
  onOpenIntelligence?: () => void
  onOpenHistory?: () => void
  onOpenMeeting?: (file: string) => void
}): JSX.Element {
  const showIntelligence = section === 'all' || section === 'intelligence'
  const showConnections = section === 'all' || section === 'connections'
  const initialLayout = layoutSnapshot()
  const [meetings, setMeetings] = useState<MeetingSummary[] | null>(null)
  const [brainLine, setBrainLine] = useState(initialLayout.line)
  const [brainOk, setBrainOk] = useState(initialLayout.ok)
  const [brainItems, setBrainItems] = useState<string[]>([])
  const [restoreArmed, setRestoreArmed] = useState(false)
  const [brainBusy, setBrainBusy] = useState(initialLayout.busy)
  const actionPending = useRef(false)
  const brainPoll = useRef(0)
  const applyBrain = (next: { line: string; ok: boolean; items: string[] }, busy: boolean): void => {
    layoutRemember({ line: next.line, ok: next.ok, busy })
    setBrainLine(next.line)
    setBrainOk(next.ok)
    setBrainItems(next.items)
    setBrainBusy(busy)
  }
  const runBrainOp = (op: 'restore' | 'reorganize'): void => {
    const act = window.toto.brainStructure
    if (typeof act !== 'function') return
    if (actionPending.current || layoutSnapshot().busy) return
    actionPending.current = true
    const mine = (brainPoll.current += 1)
    applyBrain(
      {
        line: op === 'restore' ? 'Restoring the previous layout.' : 'Reorganizing the brain.',
        ok: true,
        items: []
      },
      true
    )
    void Promise.resolve()
      .then(() => act({ op }))
      .then((view: BrainStructureView) => {
        if (brainPoll.current !== mine) return
        brainPoll.current += 1
        applyBrain(brainLineAfterAction(op, view), false)
      })
      .catch(() => {
        if (brainPoll.current !== mine) return
        brainPoll.current += 1
        applyBrain(brainLineAfterAction(op, undefined), false)
      })
      .finally(() => {
        if (brainPoll.current !== mine && brainPoll.current !== mine + 1) return
        if (brainPoll.current === mine) brainPoll.current += 1
        actionPending.current = false
      })
  }
  useEffect(() => {
    if (!showIntelligence) return
    const read = window.toto.brainStructure
    if (typeof read !== 'function') return
    let alive = true
    const tick = (): void => {
      const sent = brainPoll.current
      void Promise.resolve()
        .then(() => read({ op: 'status' }))
        .then((view: BrainStructureView) => {
          if (!alive || !brainPollCurrent(sent, brainPoll.current)) return
          if (!view || !shouldApplyBrainStatus(view, actionPending.current)) return
          const progress = typeof view.progress === 'string' ? view.progress.trim() : ''
          const busy = progress.length > 0 || (actionPending.current && layoutSnapshot().busy)
          applyBrain(brainLineAfterRead(view), busy)
        })
        .catch(() => {
          if (!alive || !brainPollCurrent(sent, brainPoll.current)) return
          if (layoutSnapshot().busy) return
          applyBrain(brainLineAfterReadFailure(), false)
        })
    }
    const onVisible = (): void => {
      if (typeof document !== 'undefined' && !document.hidden) tick()
    }
    tick()
    const id = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      tick()
    }, 2000)
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible)
    return () => {
      alive = false
      window.clearInterval(id)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
    }
  }, [showIntelligence])
  useEffect(() => {
    if (!showIntelligence) return
    let alive = true
    void window.toto
      .recallList()
      .then((list) => {
        if (alive) {
          setMeetings(list)
        }
      })
      .catch(() => {
        if (alive) setMeetings([])
      })
    return () => {
      alive = false
    }
  }, [showIntelligence])
  const recent = (meetings ?? []).slice(0, 6)
  // MeetingSummary.date is an ISO stamp: render it as a short human date ("Jun 30"), not a log line.
  const shortDate = (iso: string): string => {
    const d = new Date(iso)
    return isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  }

  return (
    <div className="flex flex-col gap-6">
      {showIntelligence ? (
        <>
          <Section title="Brain">
            <div className="cl-card flex flex-col gap-2 px-3 py-3">
              <div
                aria-live="polite"
                className={
                  'text-[13px] ' +
                  (brainOk ? 'text-[color:var(--cl-foreground)]' : 'text-[color:var(--color-danger)]')
                }
              >
                {brainLine}
              </div>
              {brainItems.length > 0 ? (
                <ul className="m-0 flex list-disc flex-col gap-1 pl-4 text-[12px] text-[color:var(--cl-muted-foreground)]">
                  {brainItems.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              ) : null}
              <button
                type="button"
                disabled={brainBusy}
                className={
                  'no-drag cl-focus w-fit rounded-[10px] bg-[var(--cl-primary)] ' +
                  'px-3 py-2 text-[12px] font-medium text-white disabled:opacity-50'
                }
                onClick={() => {
                  runBrainOp('reorganize')
                }}
              >
                Reorganize
              </button>
              {restoreArmed ? (
                <div className="flex flex-col gap-2">
                  <p className="m-0 text-[12px] text-[color:var(--cl-foreground)]">Restore the previous layout?</p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={brainBusy}
                      className={
                        'no-drag cl-focus w-fit rounded-[10px] bg-[var(--cl-primary)] ' +
                        'px-3 py-2 text-[12px] font-medium text-white disabled:opacity-50'
                      }
                      onClick={() => {
                        if (actionPending.current || layoutSnapshot().busy) return
                        setRestoreArmed(false)
                        runBrainOp('restore')
                      }}
                    >
                      Restore previous layout
                    </button>
                    <button
                      type="button"
                      className="no-drag cl-focus w-fit rounded-[10px] px-3 py-2 text-[12px]"
                      onClick={() => setRestoreArmed(false)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={brainBusy}
                  className={
                    'no-drag cl-focus w-fit px-3 py-2 text-[12px] ' +
                    'text-[color:var(--cl-muted-foreground)] disabled:opacity-50'
                  }
                  onClick={() => {
                    if (actionPending.current || layoutSnapshot().busy) return
                    setRestoreArmed(true)
                  }}
                >
                  Restore previous layout
                </button>
              )}
              <p className="m-0 text-[11px] text-[color:var(--cl-muted-foreground)]">
                Copies the folder before moving files.
              </p>
            </div>
          </Section>

          <Section title="Mantu Intelligence">
            <div className="cl-card flex items-center gap-3 px-3 py-3">
              <MantuMark size={34} />
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-medium text-[color:var(--cl-foreground)]">Intelligence dashboard</div>
                <div className="truncate text-[11px] text-[color:var(--cl-muted-foreground)]">
                  Graphs and insights from {meetings === null ? 'your' : meetings.length} indexed meeting
                  {meetings !== null && meetings.length === 1 ? '' : 's'}.
                </div>
              </div>
              <button
                type="button"
                onClick={onOpenIntelligence}
                disabled={!onOpenIntelligence}
                className="no-drag cl-focus flex shrink-0 items-center gap-1.5 rounded-[10px] bg-[var(--cl-primary)] px-3 py-2 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                <ExternalLink size={13} /> Open
              </button>
            </div>
          </Section>

          <TimeSavedSettings settings={settings} patch={patch} />

          <Section title="Meetings & follow-up" icon={FolderOpen}>
            <div className="flex flex-col gap-1.5">
              {meetings === null ? (
                <div className="cl-card px-3 py-2.5">
                  <AgentStatus kind="searching" size="inline" caption />
                </div>
              ) : recent.length === 0 ? (
                <div className="cl-card px-3 py-2.5 text-[12px] text-[color:var(--cl-muted-foreground)]">
                  No meetings saved yet. They appear here as soon as one ends.
                </div>
              ) : (
                recent.map((m) => (
                  <button
                    key={m.file}
                    type="button"
                    onClick={() => onOpenMeeting?.(m.file)}
                    disabled={!onOpenMeeting}
                    className="no-drag cl-focus cl-card flex items-center gap-2.5 px-3 py-2.5 text-left transition-colors hover:bg-white/[0.06] disabled:opacity-60"
                  >
                    {m.locked ? (
                      <Lock
                        size={14}
                        className="shrink-0 text-[color:var(--cl-muted-foreground)]"
                        aria-label="Encrypted, can't be opened on this device"
                      />
                    ) : (
                      <FileText size={14} className="shrink-0 text-[color:var(--color-accent-text)]" />
                    )}
                    <span className="min-w-0 flex-1 truncate text-[12px] text-[color:var(--cl-foreground)]">
                      {m.title}
                    </span>
                    {/* Locked: a real encrypted meeting that couldn't be decrypted on this device; surface it
                        here too (matches RecallView's row) so the click isn't a silent dead end with no cue. */}
                    {m.locked && (
                      <span className="shrink-0 rounded-full bg-white/[0.06] px-2 py-0.5 text-[11px] text-[color:var(--cl-muted-foreground)]">
                        Locked
                      </span>
                    )}
                    <span className="shrink-0 text-[11px] text-[color:var(--cl-muted-foreground)]">
                      {shortDate(m.date)}
                      {m.durationMin ? ` · ${m.durationMin} min` : ''}
                    </span>
                  </button>
                ))
              )}
              <button
                type="button"
                onClick={onOpenHistory}
                disabled={!onOpenHistory}
                className="no-drag cl-focus mt-1 flex items-center justify-center gap-1.5 rounded-[10px] border border-[var(--cl-input)] bg-white/[0.04] px-3 py-2 text-[12px] text-[color:var(--cl-foreground)] hover:bg-white/[0.08] disabled:opacity-50"
              >
                {HISTORY_LABEL}
              </button>
            </div>
          </Section>

          <GraphSection settings={settings} patch={patch} />

          <Section title="Brain consolidation" icon={Cpu}>
            <div className="flex items-center justify-between gap-3 px-1 py-1 text-[12px]">
              <span className="text-[color:var(--cl-muted-foreground)]">Index runs</span>
              <span className="text-[color:var(--cl-foreground)]">06:00 · 12:00 · 18:00 local time</span>
            </div>
            <ToggleRow
              disabled={settings.managedKeys.includes('brainConsolidation')}
              label="Extra batch extracts between slots"
              on={settings.brainConsolidation.enabled}
              onChange={(v) => patch({ brainConsolidation: { ...settings.brainConsolidation, enabled: v } })}
            />
            {settings.brainConsolidation.enabled && (
              <>
                <div className="mt-2 flex items-center justify-between gap-3">
                  <span className="text-[12px] text-[color:var(--cl-foreground)]">Max passes per day</span>
                  <select
                    className="no-drag cl-focus rounded-lg border border-[var(--cl-input)] bg-white/[0.04] px-2 py-1 text-[12px]"
                    value={settings.brainConsolidation.maxPassesPerDay}
                    onChange={(e) =>
                      patch({
                        brainConsolidation: {
                          ...settings.brainConsolidation,
                          maxPassesPerDay: Number(e.target.value) as 1 | 2 | 3 | 4
                        }
                      })
                    }
                  >
                    {[1, 2, 3, 4].map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </div>
              </>
            )}
          </Section>

          <Section title="Published wiki (Dust-readable)" icon={FileText}>
            <ToggleRow
              disabled={settings.managedKeys.includes('publishBrainPages')}
              label="Publish meeting intelligence"
              desc={wikiPublishDisclosure(settings.encryptTranscripts).copy}
              on={settings.publishBrainPages}
              onChange={(v) => patch({ publishBrainPages: v })}
            />
            {settings.publishBrainPages && (
              <div className="cl-card mt-2 px-3 py-2.5">
                <div className="flex items-center gap-2">
                  <FolderOpen size={15} className="shrink-0 text-[color:var(--cl-primary)]" />
                  <span className="min-w-0 flex-1 text-[12px] text-[color:var(--cl-foreground)]">
                    Give Claude your second brain
                  </span>
                </div>
                <p className="mt-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
                  The published folder includes a{' '}
                  <span className="font-medium text-[color:var(--cl-foreground)]">CLAUDE.md</span> entry doc that
                  orients Claude. Point Claude at this folder (add it to a Claude Project, open it in Claude Desktop, or
                  sync it via a connector) and Claude reads your meetings, people, and deals directly and surfaces your
                  next steps. Nothing here is a raw transcript.
                </p>
                <div className="mt-2">
                  <OpenClaudeFolderButton />
                </div>
              </div>
            )}
          </Section>
        </>
      ) : null}

      {showConnections ? (
        <>
          <BrainConnectionsSection settings={settings} patch={patch} />
          <OperatorMcpServersSection />
          <ExpandableSection title="Power & integrations">
            <LocalToolsSection />
          </ExpandableSection>
        </>
      ) : null}
    </div>
  )
}

/**
 * Read-only list of MCP connections Operator has registered on this seat (coordinator addition to
 * PLAN.md P2.2b #3: hubspot/salesforce/pipedrive/notion/custom-mcp — anything beyond the three kinds
 * the cards above manage locally). Renders nothing when the Operator hasn't delivered any. Rows are
 * informational only: there is nothing to configure here, Operator owns the credential and endpoint.
 */
export function OperatorMcpServersSection(): JSX.Element | null {
  const [servers, setServers] = useState<Array<{ id: string; kind: string; label: string; tools: string[] }>>([])
  useEffect(() => {
    let cancelled = false
    const refresh = (): void => {
      void window.toto
        .operatorStatus()
        .then((status) => {
          if (!cancelled) setServers(status.mcpServers)
        })
        .catch(() => undefined)
    }
    const onVisible = (): void => {
      if (typeof document !== 'undefined' && !document.hidden) refresh()
    }
    refresh()
    const t = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      refresh()
    }, 15_000)
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      clearInterval(t)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  if (servers.length === 0) return null

  return (
    <Section
      title="Operator-managed connections"
      desc="Delivered by Métis Operator. Credential and endpoint are managed there, not on this device."
      notice="privacy"
      icon={Link2}
    >
      <div className="flex flex-col gap-2">
        {servers.map((s) => (
          <div
            key={s.id}
            className="flex flex-col gap-1 rounded-[10px] border border-[var(--cl-border)] bg-white/[0.02] p-3"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-medium text-[color:var(--cl-foreground)]">{s.label}</span>
              <span className={activePillStyle}>
                <CircleCheck size={12} /> Managed by Operator
              </span>
            </div>
            <span className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
              {s.tools.length > 0 ? `Tools: ${s.tools.join(', ')}` : 'Tools not listed yet.'}
            </span>
          </div>
        ))}
      </div>
    </Section>
  )
}

export function GraphSection({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
}): JSX.Element {
  const [status, setStatus] = useState<GraphStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [rebuildErr, setRebuildErr] = useState<string | null>(null)
  const [statusErr, setStatusErr] = useState(false)
  // Only the newest read may paint. A slower rejection must not replace a status that already arrived.
  const refreshGen = useRef(0)
  const refresh = (): void => {
    const gen = ++refreshGen.current
    void window.toto.graphifyStatus().then(
      (next) => {
        if (gen !== refreshGen.current) return
        setStatus(next)
        setStatusErr(false)
      },
      () => {
        if (gen !== refreshGen.current) return
        setStatusErr(true)
      }
    )
  }
  useEffect(() => {
    refresh()
    return () => {
      refreshGen.current += 1
    }
  }, [settings.graphifyEnabled])
  useEffect(() => {
    if (!status?.building) return
    let cancelled = false
    const timer = setTimeout(() => {
      const gen = ++refreshGen.current
      const live = (): boolean => !cancelled && gen === refreshGen.current
      void window.toto.graphifyStatus().then(
        (next) => {
          if (!live()) return
          setStatus(next)
          setStatusErr(false)
        },
        () => {
          if (live()) setStatus((prev) => (prev?.building ? { ...prev } : prev))
        }
      )
    }, 3_000)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [status])
  const rebuild = async (): Promise<void> => {
    setBusy(true)
    setRebuildErr(null)
    const gen = ++refreshGen.current
    try {
      const next = await window.toto.graphifyRebuild()
      if (gen !== refreshGen.current) return
      setStatus(next)
      setStatusErr(false)
    } catch (e) {
      // Without this catch a rejected rebuild leaves the button spinning.
      if (gen !== refreshGen.current) return
      setRebuildErr(e instanceof Error ? e.message : 'Could not rebuild the graph.')
    } finally {
      setBusy(false)
    }
  }

  const openGraph = (): void => {
    setRebuildErr(null)
    void window.toto.graphifyOpenGraph().then(
      (opened) => setRebuildErr(openGraphMessage(opened)),
      (e) => setRebuildErr(e instanceof Error ? e.message : 'Could not open the graph.')
    )
  }

  return (
    <Section title="Knowledge graph" icon={Network}>
      <ToggleRow
        disabled={settings.managedKeys.includes('graphifyEnabled')}
        label="Build a knowledge graph of my notes"
        on={settings.graphifyEnabled}
        onChange={(v) => patch({ graphifyEnabled: v })}
      >
        <div className="mt-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
          Each rebuild is a model call: Claude Code on this device, or a cloud model with your Claude or OpenAI key.
        </div>
      </ToggleRow>
      {settings.graphifyEnabled && (
        <div className="mt-2 flex flex-col gap-2">
          <div className="cl-card flex items-center gap-2 px-3 py-2.5 text-[12px]">
            <Network
              size={15}
              className={
                status?.installed ? 'text-[color:var(--cl-primary)]' : 'text-[color:var(--cl-muted-foreground)]'
              }
            />
            {statusErr ? (
              <>
                <span role="alert" className="min-w-0 flex-1 text-[color:var(--color-danger)]">
                  Could not read the graph status.
                </span>
                <button
                  type="button"
                  onClick={refresh}
                  className={
                    'no-drag cl-focus shrink-0 rounded-[10px] border border-[var(--cl-input)] ' +
                    'bg-white/[0.04] px-2.5 py-1 text-[12px] text-[color:var(--cl-foreground)] ' +
                    'hover:bg-white/[0.08]'
                  }
                >
                  Retry
                </button>
              </>
            ) : !status ? (
              <AgentStatus kind="loading" size="inline" caption />
            ) : !status.installed ? (
              <span className="text-[color:var(--cl-muted-foreground)]">
                The optional knowledge-graph tool is not installed. Install graphifyy explicitly, then reopen Settings.
              </span>
            ) : !status.backend ? (
              <span className="text-[color:var(--cl-muted-foreground)]">
                Connect Claude Code, or add a Claude or OpenAI key in Settings, AI tab, to build the graph.
              </span>
            ) : status.error && !status.hasGraph ? (
              <span className="text-[color:var(--color-danger)]">{status.error}</span>
            ) : status.building || busy ? (
              'Building the graph…'
            ) : status.hasGraph ? (
              <span className="text-[color:var(--cl-foreground)]">
                {status.nodes ?? 0} nodes · {status.edges ?? 0} links
              </span>
            ) : (
              <span className="text-[color:var(--cl-muted-foreground)]">
                No graph yet. Select Rebuild now to create one.
              </span>
            )}
          </div>
          <ToggleRow
            disabled={settings.managedKeys.includes('graphifyAutoRebuild')}
            label="Auto-rebuild after each note"
            on={settings.graphifyAutoRebuild}
            onChange={(v) => patch({ graphifyAutoRebuild: v })}
          >
            <div className="mt-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
              Updates the graph shortly after you save a note. Turn this off to update only when you select Rebuild now.
            </div>
          </ToggleRow>
          <div className="flex items-center gap-2">
            <span className="shrink-0 text-[12px] text-[color:var(--cl-muted-foreground)]">Engine</span>
            <select
              value={settings.graphifyBackend}
              onChange={(e) => patch({ graphifyBackend: e.target.value as 'auto' | 'claude' | 'openai' })}
              aria-label="Graphify engine"
              className={'flex-1 ' + ctl}
            >
              <option value="auto">Auto · Claude Code, then your Claude or OpenAI key</option>
              <option value="claude">Claude · uses your Anthropic key</option>
              <option value="openai">OpenAI · uses your OpenAI key</option>
            </select>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={rebuild}
              disabled={busy || status?.building || !status?.installed || !status?.backend}
              className="no-drag cl-focus flex items-center gap-1.5 rounded-[10px] bg-[var(--cl-primary)] px-3 py-2 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50"
            >
              {busy || status?.building ? <InlineOrb kind="loading" /> : <RefreshCw size={13} />} Rebuild now
            </button>
            {status?.hasGraph && (
              <button
                type="button"
                onClick={openGraph}
                className="no-drag cl-focus flex items-center gap-1.5 rounded-[10px] border border-[var(--cl-input)] bg-white/[0.04] px-3 py-2 text-[12px] text-[color:var(--cl-foreground)] hover:bg-white/[0.08]"
              >
                <ExternalLink size={13} /> Open graph
              </button>
            )}
          </div>
          {rebuildErr && (
            <div className="flex items-center gap-1.5 text-[11px] text-[color:var(--color-danger)]">
              <AlertCircle size={12} /> {rebuildErr}
            </div>
          )}
        </div>
      )}
    </Section>
  )
}
