import { useEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  CircleCheck,
  ChevronRight,
  Cpu,
  ExternalLink,
  FileText,
  FolderOpen,
  Link2,
  Lock,
  MessageSquare,
  Network,
  RefreshCw,
  Timer
} from 'lucide-react'
import type { GraphStatus, MeetingSummary, PublicSettings } from '@shared/ipc'
import { brainSettingsLine, type BrainStructureView } from '@shared/brain-structure'
import { timeSavedFromTotals } from '@shared/time-saved'
import { wikiPublishDisclosure } from '@shared/wiki-publish-disclosure'
import { MantuMark } from '../../components/MantuMark'
import { useAudioDeviceCounts } from '../../components/CaptureRightRow'
import { emptyHistoryCopy, emptyMeetingInvite, historyListWait } from '../../components/history/list-status'
import { openGraphMessage } from '../../lib/open-outcome-copy'
import { TimeSavedView } from '../../components/TimeSavedView'
import { AgentStatus, InlineOrb } from '../../components/AgentStatus'
import { Section } from '../../ui/Section'
import { ToggleRow } from '../../ui/Toggle'
import { ctl } from '../../ui/ctl'
import {
  activePillStyle,
  ClickupCard,
  McpConnectionCard,
  odooConnectionDesc,
  PlaneCard,
  poloConnectionTitle,
  pushSendsDesc
} from './ProductConnections'
import { AutomationSections } from './AutomationSections'
import { CustomMcpSection } from './CustomMcpSection'
import { OpenClaudeFolderButton } from './OpenClaudeFolderButton'
import { DustConnectionRow } from './connections/DustConnectionRow'

function dustSignOutUnavailable(): Promise<void> {
  return Promise.reject(new Error('Dust sign-out is unavailable.'))
}

/** The schedule row. With nothing to read it names the times and does not say the index is running. */
export function indexScheduleLabel(noAudio: boolean | null): string {
  if (noAudio === false) return 'Index runs'
  return 'Index times'
}

/** The extra-extract row. Without an AI, it says the extract waits instead of promising one. */
export function consolidationExtractDesc(input: {
  enabled: boolean
  maxPasses: number
  canExtract: boolean
  noAudio?: boolean | null
}): string {
  if (input.noAudio === null) return 'Checking whether a microphone or speaker is connected.'
  if (input.noAudio) {
    return 'No microphone or speaker was found, so there is no meeting to save. The 06:00 / 12:00 / 18:00 check has nothing to read.'
  }
  if (!input.canExtract) {
    return input.enabled
      ? 'No AI is connected, so an extract waits. Named slots stay 06:00, 12:00, and 18:00 local time.'
      : 'No AI is connected, so an extract waits. Meetings still save. The named 06:00 / 12:00 / 18:00 local-time index still runs.'
  }
  const passes = input.maxPasses
  return input.enabled
    ? `Named slots stay 06:00, 12:00, and 18:00 local time. Up to ${passes} extra consolidation pass${passes === 1 ? '' : 'es'} may run between slots. New meetings still save immediately; extracts can wait for the next named pass.`
    : 'Off: each saved meeting is indexed with an LLM extract as soon as it lands (higher token use). The named 06:00 / 12:00 / 18:00 local-time index still runs.'
}

// Last recent-meetings list fetched this session — reused on remount so revisiting this tab shows the
// prior list instantly instead of flashing "Loading…" again, while the effect below still refreshes it.
let lastMeetings: MeetingSummary[] | null = null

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
  const audioDevices = useAudioDeviceCounts()
  const canListen = audioDevices == null ? null : audioDevices.input > 0
  const noSpeaker = audioDevices != null && audioDevices.output === 0
  const writeupEmpty = emptyMeetingInvite('writeup', canListen, noSpeaker)
  const savedEmpty =
    audioDevices != null && audioDevices.input === 0 && audioDevices.output === 0
      ? emptyMeetingInvite('saved', false, true)
      : undefined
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
      <TimeSavedView
        meetingWriteupMinutes={saved.savedMinutes}
        meetingCount={saved.meetings}
        emptyCopy={savedEmpty}
      />
      <div className="cl-card px-3.5 py-3">
        <div className="mb-2 text-[12px] font-medium text-[color:var(--cl-foreground)]">
          Write-up estimate
        </div>
        {saved.meetings === 0 ? (
          <div className="text-[12px] text-[color:var(--cl-muted-foreground)]">
            {writeupEmpty}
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

export function IntelligenceTab({
  settings,
  patch,
  clearKey = dustSignOutUnavailable,
  refreshSettings = async () => {},
  onOpenIntelligence,
  onOpenHistory,
  onOpenMeeting
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
  clearKey?: (provider: 'dust') => Promise<void>
  refreshSettings?: () => Promise<void>
  onOpenIntelligence?: () => void
  onOpenHistory?: () => void
  onOpenMeeting?: (file: string) => void
}): JSX.Element {
  const audioDevices = useAudioDeviceCounts()
  const noAudio: boolean | null =
    audioDevices == null ? null : audioDevices.input === 0 && audioDevices.output === 0
  const canExtract = !!(settings.providerReady || settings.localSuggestReady || settings.localFallbackReady)
  const emptyMeetings = emptyHistoryCopy(
    '',
    audioDevices == null ? null : audioDevices.input > 0,
    audioDevices != null && audioDevices.output === 0
  )
  const [meetings, setMeetings] = useState<MeetingSummary[] | null>(lastMeetings)
  const [brainLine, setBrainLine] = useState('Checking the brain.')
  const [brainItems, setBrainItems] = useState<string[]>([])
  const [canRestore, setCanRestore] = useState(false)
  const [restoreArmed, setRestoreArmed] = useState(false)
  useEffect(() => {
    const read = window.toto.brainStructure
    if (typeof read !== 'function') return
    let alive = true
    const tick = (): void => {
      void Promise.resolve(read({ op: 'status' }))
        .then((view: BrainStructureView) => {
          if (!alive || !view) return
          setBrainLine(view.line || 'Organized')
          setBrainItems(view.items ?? [])
          setCanRestore(view.canRestore === true)
          if (view.canRestore !== true) setRestoreArmed(false)
        })
        .catch(() => undefined)
    }
    tick()
    const id = window.setInterval(tick, 2000)
    return () => {
      alive = false
      window.clearInterval(id)
    }
  }, [])
  useEffect(() => {
    let alive = true
    void window.toto.recallList().then((list) => {
      if (alive) {
        setMeetings(list)
        lastMeetings = list
      }
    })
    return () => {
      alive = false
    }
  }, [])
  const recent = (meetings ?? []).slice(0, 6)
  // MeetingSummary.date is an ISO stamp — render it as a short human date ("Jun 30"), not a log line.
  const shortDate = (iso: string): string => {
    const d = new Date(iso)
    return isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  }

  return (
    <div className="flex flex-col gap-6">
      <Section title="Brain">
        <div className="cl-card flex flex-col gap-2 px-3 py-3">
          <div aria-live="polite" className="text-[13px] text-[color:var(--cl-foreground)]">
            {brainSettingsLine({
              meetings: meetings == null ? null : meetings.length,
              line: brainLine,
              itemCount: brainItems.length
            })}
          </div>
          {brainItems.length > 0 ? (
            <>
              <ul className="m-0 flex list-disc flex-col gap-1 pl-4 text-[12px] text-[color:var(--cl-muted-foreground)]">
                {brainItems.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
              <button
                type="button"
                className={
                  'no-drag cl-focus w-fit rounded-[10px] bg-[var(--cl-primary)] ' +
                  'px-3 py-2 text-[12px] font-medium text-white'
                }
                onClick={() => {
                  const act = window.toto.brainStructure
                  if (typeof act === 'function') void act({ op: 'reorganize' })
                }}
              >
                Reorganize
              </button>
              <p className="m-0 text-[11px] text-[color:var(--cl-muted-foreground)]">
                Copies the folder before moving files.
              </p>
            </>
          ) : null}
          {restoreArmed ? (
            <div className="flex flex-col gap-2">
              <p className="m-0 text-[12px] text-[color:var(--cl-foreground)]">Restore the previous layout?</p>
              <div className="flex gap-2">
                <button
                  type="button"
                  className={
                    'no-drag cl-focus w-fit rounded-[10px] bg-[var(--cl-primary)] ' +
                    'px-3 py-2 text-[12px] font-medium text-white'
                  }
                  onClick={() => {
                    setRestoreArmed(false)
                    const act = window.toto.brainStructure
                    if (typeof act === 'function') void act({ op: 'restore' })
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
          ) : canRestore ? (
            <button
              type="button"
              className="no-drag cl-focus w-fit px-3 py-2 text-[12px] text-[color:var(--cl-muted-foreground)]"
              onClick={() => setRestoreArmed(true)}
            >
              Restore previous layout
            </button>
          ) : null}
        </div>
      </Section>

      <Section title="Mantu Intelligence">
        <div className="cl-card flex items-center gap-3 px-3 py-3">
          <MantuMark size={34} />
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium text-[color:var(--cl-foreground)]">Intelligence dashboard</div>
            <div className="truncate text-[11px] text-[color:var(--cl-muted-foreground)]">
              {meetings === null
                ? 'Checking saved meetings.'
                : meetings.length === 0
                  ? 'No meetings indexed yet.'
                  : `Graphs and insights from ${meetings.length} indexed meeting${meetings.length === 1 ? '' : 's'}.`}
            </div>
          </div>
          <button
            type="button"
            onClick={onOpenIntelligence}
            disabled={!onOpenIntelligence}
            className="no-drag cl-focus flex shrink-0 items-center gap-1.5 rounded-[10px] bg-[var(--cl-primary)] px-3 py-2 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            <ChevronRight size={13} /> Open
          </button>
        </div>
      </Section>

      <TimeSavedSettings settings={settings} patch={patch} />

      <AutomationSections settings={settings} patch={patch} />

      <Section title="Meetings & follow-up" icon={FolderOpen}>
        <div className="flex flex-col gap-1.5">
          {meetings === null ? (
            <div className="cl-card px-3 py-2.5">
              <p className="m-0 text-[12px] text-[color:var(--cl-muted-foreground)]" role="status">
              {historyListWait('')}
            </p>
            </div>
          ) : recent.length === 0 ? (
            <div className="cl-card px-3 py-2.5 text-[12px] text-[color:var(--cl-muted-foreground)]">
              {emptyMeetings}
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
                <span className="min-w-0 flex-1 truncate text-[12px] text-[color:var(--cl-foreground)]">{m.title}</span>
                {/* Locked: a real encrypted meeting that couldn't be decrypted on this device — surface it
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
            Open full history
          </button>
        </div>
      </Section>

      <GraphSection
        settings={settings}
        patch={patch}
        savedMeetings={meetings == null ? null : meetings.length}
      />

      <Section title="Brain consolidation" icon={Cpu}>
        <div className="flex items-center justify-between gap-3 px-1 py-1 text-[12px]">
          <span className="text-[color:var(--cl-muted-foreground)]">{indexScheduleLabel(noAudio)}</span>
          <span className="text-[color:var(--cl-foreground)]">06:00 · 12:00 · 18:00 local time</span>
        </div>
        <ToggleRow
          disabled={settings.managedKeys.includes('brainConsolidation') || !canExtract}
          managedChip={settings.managedKeys.includes('brainConsolidation')}
          label="Extra batch extracts between slots"
          desc={
            canExtract
              ? consolidationExtractDesc({
                  enabled: settings.brainConsolidation.enabled,
                  maxPasses: settings.brainConsolidation.maxPassesPerDay,
                  canExtract: true,
                  noAudio
                })
              : undefined
          }
          on={canExtract ? settings.brainConsolidation.enabled : false}
          onChange={(v) => {
            if (!canExtract) return
            patch({ brainConsolidation: { ...settings.brainConsolidation, enabled: v } })
          }}
        >
          {!canExtract ? (
            <p className="m-0 mt-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
              {consolidationExtractDesc({
                enabled: false,
                maxPasses: settings.brainConsolidation.maxPassesPerDay,
                canExtract: false,
                noAudio
              })}
            </p>
          ) : null}
        </ToggleRow>
        {canExtract && settings.brainConsolidation.enabled && (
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
          managedChip={settings.managedKeys.includes('publishBrainPages')}
          label="Publish meeting intelligence"
          on={settings.publishBrainPages}
          onChange={(v) => patch({ publishBrainPages: v })}
        >
          <p className="m-0 mt-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
            {wikiPublishDisclosure(settings.encryptTranscripts, meetings == null ? null : meetings.length).copy}
          </p>
        </ToggleRow>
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
              <span className="font-medium text-[color:var(--cl-foreground)]">CLAUDE.md</span> entry doc that orients
              Claude. Point Claude at this folder (add it to a Claude Project, open it in Claude Desktop, or sync it via
              a connector) and Claude reads your meetings, people, and deals directly and surfaces your next steps.
              Nothing here is a raw transcript.
            </p>
            <div className="mt-2">
              <OpenClaudeFolderButton />
            </div>
          </div>
        )}
      </Section>

      <Section title="Connections" icon={Link2}>
        <div className="flex flex-col gap-3">
          <DustConnectionRow
            settings={settings}
            patch={patch}
            clearKey={clearKey}
            refresh={refreshSettings}
          />
          <div data-connection-row="bidstack" className="flex items-start gap-2.5">
            <MessageSquare
              size={16}
              className="mt-3 shrink-0 text-[color:var(--cl-primary)]"
              aria-hidden
            />
            <div className="min-w-0 flex-1">
              <McpConnectionCard
                settings={settings}
                patch={patch}
                kind="bidstack"
                defaultLabel="Polo Pre-Sales"
                title={poloConnectionTitle(settings.mcpConnections.some((c) => c.id === 'bidstack' && c.connected))}
                desc={pushSendsDesc(
                  'meeting recaps',
                  settings.mcpConnections.some((c) => c.id === 'bidstack' && c.connected)
                )}
                endpointPlaceholder="http://localhost:4001/mcp"
                apiKeyHint="Bearer token from Polo Pre-Sales → Developer access → API keys (mcp + write scope)"
              />
            </div>
          </div>
          <div data-connection-row="plane">
            <PlaneCard settings={settings} patch={patch} />
          </div>
          <div data-connection-row="clickup">
            <ClickupCard settings={settings} patch={patch} />
          </div>
          <div data-connection-row="odoo" className="flex items-start gap-2.5">
            <Link2 size={16} className="mt-3 shrink-0 text-[color:var(--cl-primary)]" aria-hidden />
            <div className="min-w-0 flex-1">
              <McpConnectionCard
                settings={settings}
                patch={patch}
                kind="odoo"
                defaultLabel="Odoo"
                title="Odoo"
                desc={odooConnectionDesc(settings.mcpConnections.some((c) => c.id === 'odoo' && c.connected))}
                endpointPlaceholder="https://your-company.example.com/mcp"
                apiKeyHint="API key from Odoo. The server address is the MCP endpoint your company gave you."
              />
            </div>
          </div>
        </div>
      </Section>

      <CustomMcpSection />

      <OperatorMcpServersSection />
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
      void window.toto.operatorStatus().then((status) => {
        if (!cancelled) setServers(status.mcpServers)
      })
    }
    refresh()
    const t = setInterval(refresh, 15_000)
    return () => {
      cancelled = true
      clearInterval(t)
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

/** The graph switch. With no saved meeting it does not say the graph is of notes that exist. */
export function knowledgeGraphLabel(savedMeetings?: number | null): string {
  if (savedMeetings == null || savedMeetings === 0) return 'Build a knowledge graph'
  return 'Build a knowledge graph of my notes'
}

export function GraphSection({
  settings,
  patch,
  savedMeetings = null
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
  savedMeetings?: number | null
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
      // e.g. the SSO session expired between opening Settings and clicking Rebuild — without this catch,
      // the rejection propagates past setBusy(false) and the button stays disabled/spinning forever.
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

  const builderMissing = status != null && !status.installed
  const builderUnknown = status == null && !statusErr
  const graphManaged = settings.managedKeys.includes('graphifyEnabled')
  return (
    <Section title="Knowledge graph" icon={Network}>
      <ToggleRow
        disabled={graphManaged || builderMissing || builderUnknown}
        managedChip={graphManaged}
        label={knowledgeGraphLabel(savedMeetings)}
        on={builderUnknown || builderMissing ? false : settings.graphifyEnabled}
        onChange={(v) => {
          if (builderUnknown || builderMissing) return
          patch({ graphifyEnabled: v })
        }}
      >
        <div className="mt-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
          {builderUnknown
            ? 'Checking whether the graph builder is on this computer.'
            : builderMissing
              ? 'The graph builder is not on this computer, so the graph stays off.'
              : 'Each rebuild is a model call: Claude Code on this device, or a cloud model with your Claude or OpenAI key.'}
        </div>
      </ToggleRow>
      {settings.graphifyEnabled && !builderMissing && (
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
            ) : !status.backend ? (
              <span className="text-[color:var(--cl-muted-foreground)]">
                Connect Claude Code, or add a Claude or OpenAI key in Settings → AI, to build the graph.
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
          {status?.installed ? (
          <ToggleRow
            disabled={settings.managedKeys.includes('graphifyAutoRebuild')}
            managedChip={settings.managedKeys.includes('graphifyAutoRebuild')}
            label="Auto-rebuild after each note"
            on={settings.graphifyAutoRebuild}
            onChange={(v) => patch({ graphifyAutoRebuild: v })}
          >
            <div className="mt-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
              Updates the graph shortly after you save a note. Turn this off to update only when you select Rebuild now.
            </div>
          </ToggleRow>
          ) : null}
          {status?.installed ? (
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
          ) : null}
          {status?.installed ? (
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
          ) : null}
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
