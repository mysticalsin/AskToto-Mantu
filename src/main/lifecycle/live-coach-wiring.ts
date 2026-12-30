import { net, type App, type IpcMain } from 'electron'
import { policyCapabilityFor } from '@shared/capability-router'
import type { IntelBrief, IntelTestReply, PrepMemoryItem } from '@shared/live-coach/company-intel'
import type { MonidMeetingPrepResult } from '@shared/monid-prep'
import { bootstrapMonidPrep, type MonidPrepHandle } from './monid-prep-wiring'
import type { BriefService } from '../features/live-coach/brief-service'
import { readSavedBrainConnection } from '../features/brain-connections/read-live'
import { createCoachSources } from '../features/live-coach/coach-sources'
import type { CustomMcpService } from '../features/custom-mcp/custom-mcp-service'
import type { CustomMcpRegistry } from '../features/custom-mcp/registry'
import { buildBrainContextWithSources } from '../brain/context'
import { syncAgendaMemoryIfDue } from '../brain/agenda-memory'
import { calendarPastHistoryForBrain } from '../calendar'
import { isSalesReadable } from '@shared/call-type-visibility'
import { extractionSlug } from '../brain/inputs'
import { loadMeetingExtraction } from '../brain/store'
import { brainLookupFrom, gatherCoachGrounding } from '../features/live-coach/coach-brain-context'
import { coachScreenTerms, withScreenTerms } from '../features/live-coach/coach-screen-terms'
import { activeScreenRing } from '../features/screen-ocr/screen-ring'
import {
  coachModelReady,
  coachRoute,
  createCoachAnalyzeFn,
  type CoachCallDeps
} from '../features/live-coach/coach-call'
import { loadActiveCoachingRuleLines } from '../features/live-coach/coach-dreaming'
import { registerCoachEdgeIpc, revokeCoachSurface } from '../ipc/coach-edge-ipc'
import { displayTarget } from '../display-target-runtime'
import { createCoachConsent, type CoachConsent } from '../features/live-coach/consent-store'
import type { QaHarness } from '../features/live-coach/qa-harness'
import { loadQaHarness } from '../features/live-coach/qa-harness-loader'
import { createProductionBrief, seedBrainIntoProfile } from './live-coach-brief-wiring'
import {
  consentForRecording,
  isRecordingMeetingKey,
  onRecordingEnded,
  recordingStartedAt
} from '../features/live-coach/recording-session'
import { registerCompanyIntelIpc } from '../ipc/company-intel-ipc'
import { registerLiveCoachIpc } from '../ipc/live-coach-ipc'
import { createProductionCoachContext } from '../features/live-coach/meeting-context-wiring'
import { createIntelPipeline } from '../features/company-intel/pipeline'
import { adminIntelContact } from '../features/company-intel/contact'
import { enrichBriefWithPrepDossier, findLocalMemoryContext } from '../features/company-intel/prep-dossier'
import { findExistingMantuCompassResearch } from '../features/company-intel/dust-compass-lookup'
import { createCompanyIntel, type CompanyIntel } from '../features/company-intel/service'
import { adminManagedContent, getEgressAllowlist } from '../store'
import { getSettingsObservationEpoch } from '../settings-observation'
import { hostAllowed, requestHostname } from '../net/egress-policy'
import { createIntelSummarise } from '../features/company-intel/summarise'
import { runTranscriptCompletion } from '../import-recap'
import { resolveMeetingsFolder } from '../infra/storage/paths'
import { authSessionGeneration, authStatus } from '../auth'
import type { AuthorizeSender } from '../ipc/sender-auth'
import { decryptSecret, encryptSecret } from '../secrets'
import type { OwnerSessionAuthority } from './owner-session-authority'

export interface LiveCoachWiringDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  authorizeSender: AuthorizeSender
  requireAuth(): boolean
  /** Resolved on every check: the provider seam reads live settings and keys. */
  providerDeps(): CoachCallDeps
  /** The organisation's coaching switch (the same source as `coaching` in the governance status). */
  coachingAllowed(): boolean
  /** Org-level coaching allowance (without requiring the per-user liveCoach toggle), used for Settings intel preview. */
  orgCoachingAllowed?(): boolean
  /** True only when the policy is readable and turns coaching off; the renderer hides the coach then. */
  coachingOff(): boolean
  /** What the consent store and the QA harness decision are built from, so the caller passes one dependency. */
  host: {
    app: Pick<App, 'getPath' | 'isPackaged'>
    ownerSession: Pick<OwnerSessionAuthority, 'currentOwnerKey' | 'currentTenantKey'> &
      Partial<Pick<OwnerSessionAuthority, 'onRevoked'>>
  }
  /** Test seams: a stand-in consent store, and the environment the harness flag and the QA profile folder are read from. */
  consent?: CoachConsent
  env?: { METIS_COACH_HARNESS?: string; ASKTOTO_USERDATA?: string }
  /**
   * The custom connections the coach may read from, once the person switches one on for it. Without it the coach has
   * no connections and the sources channels are not registered.
   */
  customMcp?: {
    registry: Pick<CustomMcpRegistry, 'list'>
    service: Pick<CustomMcpService, 'callTool'>
    /** The company's rule against servers of a person's own, or null. */
    ownServersRule(): Promise<string | null>
  }
  /** Test seam: a stand-in company intel. Without it the production one is built (every source off until switched on). */
  intel?: CompanyIntel
  /** Test seam: a stand-in brief. Without it the production brief and its T-10 timer are built on first need. */
  brief?: BriefService
  /** Test seam: monotonic clock for the on-device screen-term budget (defaults to performance.now). */
  screenClock?: () => number
}

const PREP_DOSSIER_CACHE_TTL_MS = 10 * 60_000
const PREP_DOSSIER_CACHE_MAX = 24

function normalizePrepCompany(company: string): string {
  return company.trim().toLowerCase().replace(/\s+/g, ' ')
}

/** Whether news was searched for this answer. Added on the way out, so a cached dossier never carries an old state. */
function withNewsState(brief: IntelBrief, reply: IntelTestReply): IntelBrief {
  if (reply.kind === 'off') return { ...brief, news: 'off' }
  if (reply.kind !== 'empty') return brief
  if (reply.unasked) return { ...brief, news: 'unasked' }
  return reply.failed?.length ? { ...brief, unreached: reply.failed } : brief
}

function compassEgressFetch(): typeof fetch {
  return ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const host = requestHostname(input)
    let allow: string[] | null = null
    try {
      allow = getEgressAllowlist()
    } catch {
      allow = null
    }
    if (!host || !hostAllowed(host, allow)) {
      return Promise.reject(new Error(`Blocked by egressAllowlist: ${host ?? 'unknown'}`))
    }
    return (net?.fetch ? net.fetch(input as string, init as never) : fetch(input, init)) as ReturnType<typeof fetch>
  }) as typeof fetch
}

/**
 * Registers the live coach model check and its consent behind the shared sender authorizer. Hangs off
 * `createOwnerSessionWiring`, so index.ts gains no lines. The provider seam is the one live translation uses. Nothing
 * live runs without a recorded yes, and the QA harness exists only in an unpackaged build started with its flag.
 */
export function monidResultToPrepMemory(company: string, res: MonidMeetingPrepResult | null): PrepMemoryItem[] {
  if (!res?.company) return []
  const c = res.company
  const facts: string[] = []
  const meta = [c.industry, c.companySize, c.headquarters].filter(Boolean).join(' · ')
  if (meta) facts.push(meta)
  if (c.techStack.length > 0) facts.push(`Stack: ${c.techStack.slice(0, 6).join(', ')}`)
  if (c.description) facts.push(c.description.slice(0, 140))
  const out: PrepMemoryItem[] = []
  if (facts.length > 0) {
    out.push({
      title: `Monid 360: ${c.name || company}`,
      summary: facts.join(' | ').slice(0, 260),
      source: 'research'
    })
  }
  const latestPost = c.recentPosts[0]
  if (latestPost?.text) {
    out.push({
      title: `${c.name || company} latest LinkedIn signal`,
      summary: latestPost.text.slice(0, 260),
      source: 'research'
    })
  }
  return out
}

export function bootstrapLiveCoach(deps: LiveCoachWiringDeps): void {
  const { ipcMain, authorizeSender, requireAuth, host } = deps
  let monidPrep: MonidPrepHandle | null = null
  try {
    monidPrep = bootstrapMonidPrep({
      ipcMain,
      authorizeSender,
      requireAuth,
      getSettings: () => deps.providerDeps().getSettings()
    })
  } catch {
    monidPrep = null
  }
  // The page names the meeting key, so a decision counts only inside the recording main owns. The QA harness has no
  // recording of its own: once it is loaded its meeting may be asked, and only then.
  let harnessLoaded = false
  const consent = consentForRecording(
    deps.consent ??
      createCoachConsent(host.app.getPath('userData'), host.ownerSession, { seal: encryptSecret, open: decryptSecret }),
    () => (harnessLoaded ? 0 : recordingStartedAt()),
    (meetingKey) => harnessLoaded || isRecordingMeetingKey(meetingKey)
  )
  let harness: QaHarness | null = null
  // Company intel: nothing is read or fetched unless the coach and a source are on. The global fetch is the one the
  // egress guard wraps, so the managed allowlist applies to it.
  const intel =
    deps.intel ??
    createCompanyIntel({
      pipeline: createIntelPipeline({
        settings: () => {
          const s = deps.providerDeps().getSettings()
          return {
            liveCoach: s.liveCoach,
            companyIntelSources: s.companyIntelSources,
            companyIntelFeeds: s.companyIntelFeeds
          }
        },
        // The SEC's contact address comes from the admin policy only, never from a setting a person can change.
        contact: () => adminIntelContact(adminManagedContent),
        fetchFn: (url, init) => fetch(url, init),
        now: Date.now,
        summarise: (items) => createIntelSummarise(deps.providerDeps())(items)
      }),
      ownDomains: () => {
        const domain = authStatus().email?.split('@')[1]?.toLowerCase()
        return domain ? [domain] : []
      }
    })
  const coachContext = createProductionCoachContext({
    harnessCalendar: () => harness?.calendar() ?? null,
    heldNews: () => {
      const held = intel.held()
      if (!held) return null
      return {
        company: held.company,
        items: held.bullets.map((bullet) => ({
          text: bullet.text,
          source: bullet.sourceName,
          sourceId: bullet.sourceId,
          date: bullet.date
        }))
      }
    }
  })
  let lastContextWarmKey: string | null = null
  const prepDossierCache = new Map<
    string,
    { companyKey: string; generatedAtMs: number; settingsEpoch: number; atMs: number; brief: IntelBrief }
  >()
  const clearPrepDossierCache = (): void => {
    prepDossierCache.clear()
  }
  const resetIntelAndDossierCache = (): void => {
    clearPrepDossierCache()
    intel.reset()
  }
  // What was fetched for a meeting does not outlive it: the owner signing out or changing, or that call ending.
  host.ownerSession.onRevoked?.((_ref, reason) => {
    if (reason === 'sign-out' || reason === 'auth-changed') {
      lastContextWarmKey = null
      resetIntelAndDossierCache()
      monidPrep?.reset()
      revokeCoachSurface()
      coachContext.reset()
    }
  })
  onRecordingEnded((meeting) => {
    lastContextWarmKey = null
    intel.end(meeting)
  })
  // Pre-warm both company intel (news, investments, filings, job boards) and coach context (previous meetings,
  // people we met from their company, open deals) before the call so nothing needs to search during the call.
  const prewarmForMeeting = async (meeting: {
    startMs: number
    endMs?: number
    title: string
    domains?: string[]
  }): Promise<void> => {
    await intel
      .prefetch({
        startMs: meeting.startMs,
        endMs: meeting.endMs,
        title: meeting.title,
        attendeeDomains: meeting.domains ?? []
      })
      .catch(() => undefined)
    // Refresh coachContext after intel finishes so the cached snapshot already includes held news & job openings,
    // without disturbing an already-live recording's pinned context or repeating identical T-30 -> T-10 disk reloads.
    const warmKey = `${Math.trunc(meeting.startMs)}:${intel.held()?.generatedAtMs ?? 0}`
    if (recordingStartedAt() === null && !harness?.callLive() && lastContextWarmKey !== warmKey) {
      lastContextWarmKey = warmKey
      coachContext.reset()
      await coachContext.get().catch(() => undefined)
    }
  }
  // The production brief is built once; its timer then runs until the app quits.
  let production: BriefService | null = null
  const productionBrief = (): BriefService =>
    (production ??= createProductionBrief({
      app: host.app,
      ownerSession: host.ownerSession,
      requireAuth,
      coachingAllowed: deps.coachingAllowed,
      harnessCalendar: () => harness?.calendar() ?? null,
      harnessCallLive: () => harness?.callLive() ?? false,
      onMeetingPrewarm: prewarmForMeeting,
      onMeetingDue: prewarmForMeeting
    }).service)
  const brief: BriefService = deps.brief ?? {
    get: async (k) => productionBrief().get(k),
    refresh: async (k) => productionBrief().refresh(k),
    inProgress: async (k) => productionBrief().inProgress(k),
    inProgressInfo: (k) =>
      productionBrief().inProgressInfo?.(k) ?? Promise.resolve({ inProgress: false, plannedEndMs: null })
  }
  registerLiveCoachIpc({
    ipcMain,
    authorizeSender,
    requireAuth,
    analyze: (request, signal) => {
      const callDeps = deps.providerDeps()
      return createCoachAnalyzeFn(callDeps, {
        gather: (input) =>
          gatherCoachGrounding(input, {
            now: () => Date.now(),
            redact: (text) => callDeps.redactSecrets(text),
            intelHeld: () => {
              const held = intel.held()
              if (!held) return null
              return {
                company: held.company,
                bullets: held.bullets.map((b) => ({ text: b.text, sourceName: b.sourceName, date: b.date }))
              }
            },
            expandQuery: (query) => {
              try {
                const settings = callDeps.getSettings()
                // Fresh screen words steer this on-device lookup only; they never reach the prompt or a log.
                const terms = coachScreenTerms({
                  settings: () => settings,
                  coachingAllowed: deps.coachingAllowed,
                  recent: () => activeScreenRing()?.recent() ?? null,
                  now: Date.now,
                  clock: deps.screenClock
                })
                return withScreenTerms(query, terms)
              } catch {
                return query
              }
            },
            brainSearch: async (query) => {
              try {
                const s = callDeps.getSettings()
                try {
                  void syncAgendaMemoryIfDue(s, () => calendarPastHistoryForBrain(Date.now())).catch(() => undefined)
                } catch {
                  /* non-fatal background agenda sync */
                }
                return brainLookupFrom(await buildBrainContextWithSources(s, query))
              } catch {
                return { ok: false, reason: 'failed' }
              }
            }
          }),
        coachingRules: () => loadActiveCoachingRuleLines(callDeps.getSettings())
      })(request, signal)
    },
    modelReady: () => coachModelReady(deps.providerDeps()),
    coachingAllowed: deps.coachingAllowed,
    coachingOff: deps.coachingOff,
    consent,
    brief,
    context: coachContext,
    ...(deps.customMcp
      ? {
          sources: createCoachSources({
            registry: deps.customMcp.registry,
            service: deps.customMcp.service,
            ownServersRule: deps.customMcp.ownServersRule,
            settings: () => {
              const s = deps.providerDeps().getSettings()
              return {
                liveCoach: s.liveCoach,
                liveCoachSources: s.liveCoachSources,
                redactSensitive: s.redactSensitive,
                mcpConnections: s.mcpConnections
              }
            },
            redact: (text) => deps.providerDeps().redactSecrets(text),
            readBrain: readSavedBrainConnection
          })
        }
      : {})
  })
  const intelForIpc: Pick<CompanyIntel, 'sources' | 'test' | 'cues' | 'held'> = {
    sources: () => intel.sources(),
    cues: (request) => intel.cues(request),
    held: () => intel.held(),
    test: async (company): Promise<IntelTestReply> => {
      const cleanCompany = company.trim()
      if (cleanCompany.length < 2) return intel.test(company)

      const companyKey = normalizePrepCompany(cleanCompany)
      const settingsEpoch = getSettingsObservationEpoch()
      const nowMs = Date.now()
      const findFreshCached = (generatedAtMs: number): IntelBrief | null => {
        const key = `${companyKey}|${generatedAtMs}|${settingsEpoch}`
        const hit = prepDossierCache.get(key)
        if (!hit) return null
        if (nowMs - hit.atMs >= PREP_DOSSIER_CACHE_TTL_MS) {
          prepDossierCache.delete(key)
          return null
        }
        return hit.brief
      }
      const hasWarmCandidate = (): boolean => {
        for (const [k, entry] of prepDossierCache) {
          if (nowMs - entry.atMs >= PREP_DOSSIER_CACHE_TTL_MS) {
            prepDossierCache.delete(k)
            continue
          }
          if (entry.companyKey === companyKey && entry.settingsEpoch === settingsEpoch) return true
        }
        return false
      }
      const rememberCached = (generatedAtMs: number, brief: IntelBrief): void => {
        const key = `${companyKey}|${generatedAtMs}|${settingsEpoch}`
        prepDossierCache.delete(key)
        prepDossierCache.set(key, { companyKey, generatedAtMs, settingsEpoch, atMs: Date.now(), brief })
        while (prepDossierCache.size > PREP_DOSSIER_CACHE_MAX) {
          const oldest = prepDossierCache.keys().next().value
          if (oldest === undefined) break
          prepDossierCache.delete(oldest)
        }
      }

      const callDeps = deps.providerDeps()
      const settings = (() => {
        try {
          return callDeps?.getSettings?.()
        } catch {
          return undefined
        }
      })()
      const meetingsRoot = (() => {
        if (!settings) return null
        try {
          return resolveMeetingsFolder(settings)
        } catch {
          return null
        }
      })()
      // Saved meetings are read here for a briefing: recruiting calls stay out, and redaction applies.
      const meetingRead = {
        meetingsRoot,
        ...(settings
          ? {
              mayRead: async (file: string) =>
                isSalesReadable(await loadMeetingExtraction(settings, extractionSlug(file)))
            }
          : {}),
        ...(settings?.redactSensitive && callDeps?.redactSecrets
          ? { redact: (text: string) => callDeps.redactSecrets(text) }
          : {})
      }
      const askFastLlm = (() => {
        if (!settings) return undefined
        try {
          const { candidates } = coachRoute(callDeps)
          if (candidates.length === 0) return undefined
          return ({ system, user, signal }: { system: string; user: string; signal: AbortSignal }) =>
            runTranscriptCompletion(
              {
                reqId: `prep-dossier-${Date.now()}`,
                system,
                transcript: user,
                idleMs: 3_500,
                disableThinking: true,
                maxOutputTokens: 700,
                policyCapability: policyCapabilityFor('suggest') ?? 'askChat',
                candidates,
                label: 'Prep dossier',
                noneMessage: 'No AI provider is ready for prep dossier refinement.',
                signal
              },
              callDeps
            )
        } catch {
          return undefined
        }
      })()
      const fetchImpl = compassEgressFetch()
      const mantuCompassLookup = (() => {
        const workspaceId = settings?.dustWorkspaceId?.trim() ?? ''
        const apiKey = callDeps?.getApiKey?.('dust')?.trim() ?? ''
        if (!workspaceId || !apiKey) return undefined
        return (target: string) =>
          findExistingMantuCompassResearch(target, {
            workspaceId,
            apiKey,
            baseUrl: settings?.dustBaseUrl,
            fetchImpl
          })
      })()

      // Fast path: when a warm PrepDossier entry already exists for this (company, settingsEpoch), check
      // intel.test(company) first (hits 6h pipeline cache in <1ms) and return the cached dossier immediately
      // without repeating disk scans, Dust GETs, or LLM refinement.
      let reply: IntelTestReply
      let localMemory: Awaited<ReturnType<typeof findLocalMemoryContext>>
      let compassHit: Awaited<ReturnType<typeof findExistingMantuCompassResearch>>
      let monidHit: MonidMeetingPrepResult | null = null
      if (hasWarmCandidate()) {
        reply = await intel.test(company)
        if (reply.kind === 'unclear') return reply
        const briefGenMs = reply.kind === 'ready' ? (reply.brief?.generatedAtMs ?? 0) : 0
        const cached = findFreshCached(briefGenMs)
        if (cached) {
          return {
            kind: 'ready',
            brief: withNewsState(cached, reply),
            ...(reply.needsContact ? { needsContact: true } : {})
          }
        }
        ;[localMemory, compassHit, monidHit] = await Promise.all([
          findLocalMemoryContext({ company: cleanCompany, ...meetingRead }).catch(() => []),
          mantuCompassLookup ? mantuCompassLookup(cleanCompany).catch(() => null) : Promise.resolve(null),
          monidPrep ? monidPrep.lookupCompanyForCoach(cleanCompany).catch(() => null) : Promise.resolve(null)
        ])
      } else {
        // Cold path: overlap public intel, saved meetings, MantuCompass Dust, and Monid 360 in parallel.
        ;[reply, localMemory, compassHit, monidHit] = await Promise.all([
          intel.test(company),
          findLocalMemoryContext({ company: cleanCompany, ...meetingRead }).catch(() => []),
          mantuCompassLookup ? mantuCompassLookup(cleanCompany).catch(() => null) : Promise.resolve(null),
          monidPrep ? monidPrep.lookupCompanyForCoach(cleanCompany).catch(() => null) : Promise.resolve(null)
        ])
        if (reply.kind === 'unclear') return reply
      }
      const monidMemory = monidResultToPrepMemory(cleanCompany, monidHit)
      const combinedLocalMemory = monidMemory.length > 0 ? [...monidMemory, ...localMemory] : localMemory

      const briefGenMs = reply.kind === 'ready' ? (reply.brief?.generatedAtMs ?? 0) : 0
      try {
        // Even when major-media intel is 'off', enrich if MantuCompass, Monid 360, or local Second Brain found context.
        const enriched = await enrichBriefWithPrepDossier({
          company,
          brief: reply.kind === 'ready' ? reply.brief : null,
          preloadedLocalMemory: combinedLocalMemory,
          preloadedCompassHit: compassHit,
          ...(askFastLlm ? { askFastLlm } : {})
        })
        if (enriched) {
          rememberCached(briefGenMs, enriched)
          return {
            kind: 'ready',
            brief: withNewsState(enriched, reply),
            ...(reply.needsContact ? { needsContact: true } : {})
          }
        }
      } catch {
        // Fall back to the verified intel reply if dossier enrichment fails.
      }
      return reply
    }
  }
  registerCompanyIntelIpc({
    ipcMain,
    authorizeSender,
    requireAuth,
    coachingAllowed: deps.coachingAllowed,
    testAllowed: deps.orgCoachingAllowed ?? deps.coachingAllowed,
    consent,
    intel: intelForIpc
  })
  // The right-edge coach window: it exists only while the coach is switched on, and is fed by the overlay.
  registerCoachEdgeIpc({
    ipcMain,
    authorizeSender,
    display: displayTarget,
    sessionGeneration: authSessionGeneration,
    signedIn: () => authStatus().signedIn
  })
  // The timer has to run before anyone asks, so the production brief is built now.
  if (!deps.brief) {
    try {
      productionBrief()
    } catch {
      // The brief then answers unavailable on every ask; the coach itself is unaffected.
    }
  }
  // The harness and its seed are part of every build. They are unreachable unless the build is unpackaged and started
  // with the flag, and the seed also needs a profile folder: all checked before any channel is registered or written.
  const env = deps.env ?? process.env
  const qa = loadQaHarness({ isPackaged: host.app.isPackaged, flag: env.METIS_COACH_HARNESS })
  if (!qa) return
  harnessLoaded = true
  harness = qa
  qa.register({
    ipcMain,
    authorizeSender,
    requireAuth,
    ...(env.ASKTOTO_USERDATA?.trim() ? { seedBrain: (fixture) => seedBrainIntoProfile(fixture, env) } : {})
  })
}
