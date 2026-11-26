import { BotRunner } from '../core/bot-runner'
import type { BotOutcome, BotRunnerConfig } from '../core/bot-runner'
import type { AuditEvent, AuditSink, BotMetrics, LeaseClient } from '../core/types'
import { FakeLeaseClient } from '../fake/fake-lease'
import { FakeMeetingProvider } from '../fake/fake-meeting'
import type { FakeMeetingOptions } from '../fake/fake-meeting'
import { FakeTranscriber } from '../fake/fake-transcriber'
import { VirtualClock } from '../fake/virtual-clock'

export const HOST = { id: 'p-ada', name: 'Ada Example', isHost: true }
export const GUEST = { id: 'p-ben', name: 'Ben Sample', isHost: false }
export const GUEST2 = { id: 'p-cleo', name: 'Cleo Demo', isHost: false }

/** Tone to line script shared by the scenarios. 300 Hz = Ada, 500 Hz = Ben, 700 Hz = Cleo. */
export const SCRIPT: Record<number, string[]> = {
  300: [
    'Welcome everyone, let us review the launch plan today.',
    'ACTION(Ben): prepare the launch checklist',
    'Does that timeline work for you?'
  ],
  500: ['The checklist is nearly ready and I can finish it quickly.', 'ACTION: confirm the venue booking'],
  700: ['I have one question about the budget, can we discuss it?']
}

export class AuditCollector implements AuditSink {
  readonly events: AuditEvent[] = []
  record(e: AuditEvent): void {
    this.events.push(e)
  }
  names(): string[] {
    return this.events.map((e) => e.event)
  }
}

export interface World {
  clock: VirtualClock
  provider: FakeMeetingProvider
  lease: FakeLeaseClient
  transcriber: FakeTranscriber
  audit: AuditCollector
  bot: BotRunner
  config: BotRunnerConfig
  outcome: Promise<BotOutcome>
}

export function buildWorld(
  opts: Partial<Omit<FakeMeetingOptions, 'clock'>> & {
    config?: Partial<BotRunnerConfig>
    clock?: VirtualClock
    script?: Record<number, string[]>
    claimId?: string
    /** Wraps the lease the bot talks to (a spy, an outage). `w.lease` stays the underlying fake. */
    wrapLease?: (lease: FakeLeaseClient) => LeaseClient
    metrics?: BotMetrics
    /** Runs after the fakes exist and before the bot starts. */
    prepare?: (w: Omit<World, 'bot' | 'outcome'>) => void
  } = {}
): World {
  const clock = opts.clock ?? new VirtualClock(0)
  const provider = new FakeMeetingProvider({ ...opts, clock })
  const lease = new FakeLeaseClient(clock)
  const transcriber = new FakeTranscriber(opts.script ?? SCRIPT)
  const audit = new AuditCollector()
  const config: BotRunnerConfig = {
    meetingKey: 'm1:example-key',
    claimId: opts.claimId ?? 'claim-1',
    joinUrl: provider.joinUrl,
    hostName: HOST.name,
    lang: 'en',
    ...opts.config
  }
  const pre = { clock, provider, lease, transcriber, audit, config }
  opts.prepare?.(pre)
  const bot = new BotRunner({
    clock,
    scheduler: clock,
    lease: opts.wrapLease ? opts.wrapLease(lease) : lease,
    adapter: provider,
    transcriber,
    audit,
    config,
    metrics: opts.metrics
  })
  return { clock, provider, lease, transcriber, audit, bot, config, outcome: bot.run() }
}

/** Script used by most scenarios: Ada and Ben talk in turn for ~90 s of an 100 s meeting. */
export function scriptConversation(w: World, opts: { endAtMs?: number } = {}): void {
  const p = w.provider
  p.participantJoins(0, HOST)
  p.participantJoins(0, GUEST)
  p.speak(HOST.id, 4_000, 24_000, 300)
  p.speak(GUEST.id, 25_000, 45_000, 500)
  p.speak(HOST.id, 46_000, 56_000, 300)
  if (opts.endAtMs !== undefined) p.endMeeting(opts.endAtMs)
}
