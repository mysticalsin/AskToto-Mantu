import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { ConnectorOperation, ConnectorRefusalReason } from '@shared/connector-catalog'
import type { ConnectorEffectClass } from '@shared/connector-effects'
import { CONNECTOR_CONFIRM_MAX_DETAILS } from '@shared/connector-confirm'
import type { McpEffectInput } from '@shared/mcp-effects'
import type { CustomMcpDraftPayload, CustomMcpRefusal, CustomMcpResponse, CustomMcpView } from '@shared/custom-mcp'
import { actionDigest } from '../../action-guard'
import { auditOutcome, projectCustomMcpAudit, type CustomMcpAuditEvent, type CustomMcpAuditFields } from './audit'
import { isAddressRefusal, isResponseTooLarge } from '../../mcp/mcpClient'
import {
  createActionGuardWriteGate,
  createCatalogPublisher,
  createConnectorExecutor,
  deriveConnectorAccountRef,
  writeArgsHash,
  type ConnectorAccountScope,
  type ConnectorGrantSeam,
  type ConnectorHandlers,
  type ExecutorAccountResolver
} from '../connectors'
import { fullArgs, previewArgs, safeBytes, type ArgPreview } from './arg-preview'
import { customToolEffectClass, raiseWithHints } from './effect-class'
import { checkHttpsEndpoint, customAddressGuard } from './endpoint-guard'
import { entraScopeRule } from './entra-auth'
import { listedHttpsServer, policyDigest, urlShapeRefusal, type CustomMcpPolicy, type PolicyServer } from './policy'
import {
  knowledgeLine,
  REFUSAL_FOR,
  toolAllowed,
  toolLine,
  type EntraFailure,
  type FailResponse
} from './service-helpers'
import type { Registration } from './registry'
import { toView as registrationView } from './view'
import {
  createSessionGate,
  isTlsInspectionError,
  SessionAbortedError,
  SessionBackoffError,
  ToolListTooLargeError,
  ToolsCapabilityMissingError
} from './session'
import { StdioRefusedError, stdioTarget, targetLabel } from './stdio-launch'
import { boundedArgsSchema, toolsFingerprint, validateToolList } from './tool-schema'

export type { CustomMcpSecrets, CustomMcpServiceDeps, CustomMcpWire, WireTarget } from './service-types'
import type { CustomMcpServiceDeps, CustomMcpWire, WireTarget } from './service-types'

export const CUSTOM_MCP_REVIEW_TTL_MS = 10 * 60_000
const OUTPUT_TEXT_MAX = 64 * 1024
const OUTPUT_PARTS_MAX = 32
const FAILING_AFTER = 3

const OutputSchema = z.object({
  content: z.array(z.object({ type: z.literal('text'), text: z.string().max(OUTPUT_TEXT_MAX) })).max(OUTPUT_PARTS_MAX)
})

const hex = (bytes: number): string => randomBytes(bytes).toString('hex')

export interface CallInput {
  id: string
  tool: string
  args: Record<string, unknown>
  ownerWebContentsId?: number
  /** Caller cancellation: aborts the wire call, and a call still waiting for a concurrency slot. */
  signal?: AbortSignal
}

export interface CallData {
  effect: 'read' | 'create'
  output: unknown
  /** Present for a confirmed write: what the ActionGuard receipt recorded. */
  observation?: string
}

export function createCustomMcpService(deps: CustomMcpServiceDeps) {
  const now = deps.now ?? Date.now
  const reviewTtl = deps.reviewTtlMs ?? CUSTOM_MCP_REVIEW_TTL_MS
  const writeGate = createActionGuardWriteGate()
  const failures = new Map<string, number>()
  let killSwitchOn = false
  /** Concurrency limits (2 per server, 4 global), queued-abort and per-server backoff for every wire call. */
  const gate = createSessionGate({ now })
  /** Sync lookup for the G64 classifier seam: registration id -> tool -> class, filled from every registration main reads. */
  const classes = new Map<string, Map<string, ConnectorEffectClass>>()
  const remember = (reg: Registration): void => {
    classes.set(reg.id, new Map(reg.tools.map((t) => [t.name, customToolEffectClass(t)])))
  }

  const audit = (event: CustomMcpAuditEvent, fields: CustomMcpAuditFields): void => {
    try {
      deps.audit?.(event, projectCustomMcpAudit(fields as Readonly<Record<string, unknown>>))
    } catch {
      /* audit is best effort */
    }
  }

  /** A launch-gate refusal (hash mismatch, untrusted ACL, unpinned): audited by closed word, never by path or hash. */
  const stdioRefusal = (e: unknown, serverId: string): StdioRefusedError | null => {
    if (!(e instanceof StdioRefusedError)) return null
    audit('custom_mcp.registry', { serverId, outcome: e.reason, transport: 'stdio' })
    return e
  }

  const fail = (error: CustomMcpRefusal, rule?: string, status?: 'expired'): FailResponse => ({
    ok: false,
    error,
    ...(rule ? { rule } : {}),
    ...(status ? { status } : {})
  })

  /** The first policy rule that no longer admits this registration, or null. Rechecked at boot, list, confirm and call. */
  function admits(reg: Registration, policy: CustomMcpPolicy): string | null {
    if (!policy.allow) return policy.deniedRule ?? 'customMcp.allow'
    if (reg.transport.kind === 'stdio') {
      // Policy and pinned path here (sync); the ACL and the hash are checked by `prepare` before every spawn.
      if (!policy.allowStdio) return 'customMcp.allowStdio'
      if (!deps.stdio?.pinned(reg.transport, policy)) return 'customMcp.stdioNotPinned'
    } else {
      const check = checkHttpsEndpoint(reg.transport.url, policy)
      if (!check.ok) return check.rule
      const shape = urlShapeRefusal(policy, reg.transport.url)
      if (shape) return shape
      const listed = listedHttpsServer(policy, reg.transport.url)
      if (!listed.listed) return 'customMcp.serverNotListed'
      const scopeRule = entraScopeRule(reg.auth, listed.entry)
      if (scopeRule) return scopeRule
    }
    if (reg.tools.length > policy.maxTools) return 'customMcp.maxTools'
    return null
  }

  /** The organisation's entry for this server, or null. */
  function entryOf(reg: Registration, policy: CustomMcpPolicy): PolicyServer | null {
    const { transport } = reg
    const found =
      transport.kind === 'https' ? listedHttpsServer(policy, transport.url) : deps.stdio?.listed(transport, policy)
    return found?.listed ? found.entry : null
  }

  /** Is this tool outside the organisation's tools list for the server? (Assumes `admits` already passed.) */
  const toolRule = (reg: Registration, policy: CustomMcpPolicy, tool: string): string | null =>
    toolAllowed(reg, entryOf(reg, policy), tool) ? null : 'customMcp.toolNotListed'

  /** Headers for one wire call. An entra token is fetched here, per call, and goes nowhere but the request. */
  async function headersFor(reg: Registration, onFail?: EntraFailure): Promise<Record<string, string> | null> {
    if (reg.auth.type === 'none') return {}
    if (reg.auth.type === 'entra') {
      if (reg.state !== 'enabled' && reg.state !== 'degraded') return {} // S13-3: no bearer before enable
      const r = (await deps.entra?.headers(reg.auth.scope)) ?? { ok: false as const, refusal: 'call_failed' as const }
      if (r.ok) return r.headers
      onFail?.(r)
      return null
    }
    const secret = deps.secrets.has(reg.id) ? deps.secrets.get(reg.id) : ''
    if (!secret) return null
    return reg.auth.type === 'bearer' ? { Authorization: `Bearer ${secret}` } : { [reg.auth.headerName]: secret }
  }

  async function targetFor(
    reg: Registration,
    policy: CustomMcpPolicy,
    onFail?: EntraFailure
  ): Promise<WireTarget | null> {
    if (reg.transport.kind === 'stdio') return deps.stdio ? stdioTarget(deps.stdio, reg.transport, policy) : null
    const headers = await headersFor(reg, onFail)
    return headers
      ? { url: reg.transport.url, headers, guard: customAddressGuard(policy), maxTools: policy.maxTools }
      : null
  }

  /** What the owner's confirm card covers. `allowedTools` is chosen at confirm and bound by the persisted list. */
  const reviewDigest = (reg: Registration, policy: CustomMcpPolicy): string =>
    actionDigest({
      kind: 'custom-mcp-review',
      transport: reg.transport,
      auth: reg.auth,
      toolsFingerprint: reg.toolsFingerprint,
      policyDigest: policyDigest(policy)
    })

  function toView(reg: Registration): CustomMcpView {
    const entry = entryOf(reg, deps.policy())
    return registrationView(
      reg,
      (id) => deps.secrets.has(id),
      (tool) => toolAllowed(reg, entry, tool)
    )
  }

  /** Move registrations the current policy no longer admits to `policy_blocked`; stale grants need a re-review. */
  async function reconcile(): Promise<Registration[]> {
    await deps.refreshPolicy?.()
    const policy = deps.policy()
    if (policy.killSwitch !== killSwitchOn) {
      // The one event an enterprise admin most wants to see: audit each flip once, by closed word.
      killSwitchOn = policy.killSwitch
      audit('custom_mcp.registry', { outcome: killSwitchOn ? 'kill_switch_on' : 'kill_switch_off' })
    }
    const digest = policyDigest(policy)
    const all = await deps.registry.list()
    const out: Registration[] = []
    for (const reg of all) {
      const rule = reg.state === 'disabled' || reg.state === 'policy_blocked' ? null : admits(reg, policy)
      let next = reg
      if (rule) {
        next =
          (await deps.registry.update(reg.id, (r) =>
            r.state === 'disabled' || r.state === 'policy_blocked'
              ? r
              : { ...r, state: 'policy_blocked', rule, lastError: 'policy_blocked', reviewToken: undefined }
          )) ?? reg
      } else if (reg.state === 'enabled' && reg.policyDigest !== digest) {
        next =
          (await deps.registry.update(reg.id, (r) =>
            r.state === 'enabled' ? { ...r, state: 'stale_catalog', reviewToken: undefined } : r
          )) ?? reg
      }
      remember(next)
      out.push(next)
    }
    return out
  }

  /** Connect, list tools, validate. Returns the registration patch for a successful probe. */
  async function probe(
    reg: Registration
  ): Promise<
    | { ok: true; tools: Registration['tools']; fingerprint: string }
    | { ok: false; error: CustomMcpRefusal; rule?: string }
  > {
    const policy = deps.policy()
    const rule = admits(reg, policy)
    if (rule) return fail('policy_blocked', rule)
    let entraFail: Parameters<EntraFailure>[0] | undefined
    const target = await targetFor(reg, policy, (f) => (entraFail = f))
    if (!target) return fail(entraFail?.refusal ?? 'invalid_input', undefined, entraFail?.status)
    let raw: unknown[]
    try {
      raw = await gate.run(reg.id, () => deps.wire.listTools(target))
    } catch (e) {
      const refused = stdioRefusal(e, reg.id)
      if (refused) return fail('policy_blocked', refused.rule)
      if (e instanceof SessionBackoffError) return fail('probe_failed')
      if (isTlsInspectionError(e)) return fail('tls_inspection')
      if (e instanceof ToolsCapabilityMissingError) return fail('schema_invalid')
      if (e instanceof ToolListTooLargeError) return fail('schema_invalid', 'customMcp.maxTools')
      if (isResponseTooLarge(e)) return fail('response_too_large')
      return isAddressRefusal(e) ? fail('endpoint_refused', 'customMcp.allowPrivateNetwork') : fail('probe_failed')
    }
    const validated = validateToolList(raw, { maxTools: policy.maxTools })
    if (!validated.ok) return fail('schema_invalid', validated.rule)
    return { ok: true, tools: validated.tools, fingerprint: toolsFingerprint(validated.tools) }
  }

  const mintToken = (reg: Registration, policy: CustomMcpPolicy): NonNullable<Registration['reviewToken']> => ({
    id: hex(16),
    digest: reviewDigest(reg, policy),
    expiresAt: now() + reviewTtl
  })

  // The probe takes seconds: a Disable or policy block that lands meanwhile stands. Decide on the current record `r`,
  // never on the snapshot from before the await, and let a probe write only if the state is still the one it started in.
  const probeApplies = (r: Registration, startedAs: Registration['state']) => r.state === startedAs

  async function probeAndReview(id: string): Promise<CustomMcpResponse<{ server: CustomMcpView }>> {
    await deps.refreshPolicy?.()
    const reg = await deps.registry.get(id)
    if (!reg) return fail('not_found')
    const startedAs = reg.state
    const result = await probe(reg)
    if (!result.ok) {
      await deps.registry.update(id, (r) => {
        if (!probeApplies(r, startedAs)) return r
        const wasLive = r.state === 'enabled' || r.state === 'degraded'
        const state = result.error === 'policy_blocked' ? 'policy_blocked' : wasLive ? 'degraded' : 'draft'
        const health = wasLive ? 'failing' : r.health
        return { ...r, state, health, lastError: result.error, rule: result.rule, reviewToken: undefined }
      })
      return fail(result.error, result.rule)
    }
    const policy = deps.policy()
    let outcome = null as 'unchanged' | 'changed' | null
    const updated = await deps.registry.update(id, (r) => {
      if (!probeApplies(r, startedAs)) return r
      const live = r.state === 'enabled' || r.state === 'degraded'
      if (live && r.toolsFingerprint === result.fingerprint && r.policyDigest === policyDigest(policy)) {
        outcome = 'unchanged'
        return { ...r, state: 'enabled', health: 'healthy', lastError: undefined, rule: undefined }
      }
      outcome = 'changed'
      const next: Registration = {
        ...r,
        catalogId: entryOf(r, policy)?.catalog,
        tools: result.tools,
        toolsFingerprint: result.fingerprint,
        policyDigest: policyDigest(policy),
        // Nothing the server newly declared (or silently changed) is callable until the owner re-reviews.
        allowedTools: [],
        researchTools: [],
        catalogRevision: r.catalogRevision + 1,
        state: live || r.state === 'stale_catalog' ? 'stale_catalog' : 'review',
        health: 'unknown',
        lastError: undefined,
        rule: undefined
      }
      return { ...next, reviewToken: mintToken(next, policy) }
    })
    if (outcome === 'unchanged') failures.delete(id)
    if (outcome === 'changed' && updated) remember(updated)
    return updated ? { ok: true, server: toView(updated) } : fail('not_found')
  }

  /** `catalogId` comes from the company's list, never from the page. It is saved with the row, so a failed first check keeps it. */
  async function draft(
    payload: CustomMcpDraftPayload,
    catalogId?: string
  ): Promise<CustomMcpResponse<{ server: CustomMcpView }>> {
    if (!deps.registry.scopeKey()) return fail('auth_required')
    await deps.refreshPolicy?.()
    const policy = deps.policy()
    if (payload.transport.kind === 'stdio') {
      if (!policy.allow || !policy.allowStdio) {
        return fail('policy_blocked', policy.allow ? 'customMcp.allowStdio' : (policy.deniedRule ?? 'customMcp.allow'))
      }
      if (payload.auth.type !== 'none') return fail('invalid_input')
      const verdict = (await deps.stdio?.verify(payload.transport, policy)) ?? null
      if (!verdict?.ok) return fail('policy_blocked', verdict ? verdict.rule : 'customMcp.stdioNotPinned')
    } else {
      const check = checkHttpsEndpoint(payload.transport.url, policy)
      if (!check.ok) {
        return fail(
          check.rule === 'customMcp.allow' ||
            check.rule === 'customMcp.invalid' ||
            check.rule === 'customMcp.killSwitch' ||
            check.rule === 'customMcp.notConfigured'
            ? 'policy_blocked'
            : 'endpoint_refused',
          check.rule
        )
      }
      const shape = urlShapeRefusal(policy, payload.transport.url)
      if (shape) return fail('endpoint_refused', shape)
      const listed = listedHttpsServer(policy, payload.transport.url)
      if (!listed.listed) return fail('policy_blocked', 'customMcp.serverNotListed')
      const scopeRule = entraScopeRule(payload.auth, listed.entry)
      if (scopeRule) return fail('policy_blocked', scopeRule)
    }
    const secret = payload.secret?.trim()
    // An entra registration carries no secret (its token is fetched per call); every other auth type needs one.
    if (payload.auth.type === 'entra' ? !!secret : payload.auth.type !== 'none' && !secret) return fail('invalid_input')
    const created = await deps.registry.create({
      label: payload.label,
      ...(catalogId ? { catalogId } : {}),
      transport: payload.transport,
      auth: payload.auth,
      state: 'probing',
      health: 'unknown',
      tools: [],
      allowedTools: [],
      catalogRevision: 0,
      toolsFingerprint: '',
      policyDigest: policyDigest(policy)
    })
    if (!created.ok) return fail(created.error)
    if (payload.auth.type !== 'none' && secret) deps.secrets.set(created.registration.id, secret)
    const { id } = created.registration
    const first = await probeAndReview(id)
    return first.ok ? first : { ...first, serverId: id }
  }

  /** What an enable decision binds: the exact review (digest and fingerprint) and the exact tools being switched on. */
  const enableDigest = (reg: Registration, allowed: readonly string[]): string =>
    actionDigest({
      kind: 'custom-mcp-enable',
      id: reg.id,
      reviewDigest: reg.reviewToken?.digest ?? '',
      toolsFingerprint: reg.toolsFingerprint,
      allowed: [...allowed].sort()
    })

  /** A registration that can be enabled right now, or the reason it cannot. Used before the card and again after it. */
  function reviewable(
    reg: Registration | null,
    policy: CustomMcpPolicy
  ): { ok: true; reg: Registration } | { ok: false; error: CustomMcpRefusal; rule?: string } {
    if (!reg) return fail('not_found')
    if ((reg.state !== 'review' && reg.state !== 'stale_catalog') || !reg.reviewToken) return fail('review_required')
    if (reg.reviewToken.expiresAt <= now()) return fail('review_expired')
    const rule = admits(reg, policy)
    if (rule) return fail('policy_blocked', rule)
    if (reg.reviewToken.digest !== reviewDigest(reg, policy)) return fail('review_required')
    return { ok: true, reg }
  }

  /**
   * Switch a reviewed server on. Nothing is enabled by this call: main mints the proposal on the shared confirm card
   * (server name, endpoint host, the validated tool list) and enables only if the owner decides yes there. The
   * renderer neither receives nor sends an id that authorises anything; `ownerWebContentsId` is the IPC sender.
   */
  async function requestEnable(input: {
    id: string
    allowedTools?: string[]
    ownerWebContentsId: number | undefined
  }): Promise<CustomMcpResponse<{ server: CustomMcpView }>> {
    if (!deps.registry.scopeKey()) return fail('auth_required')
    if (input.ownerWebContentsId === undefined) return fail('not_approved')
    await deps.refreshPolicy?.()
    const policy = deps.policy()
    const first = reviewable(await deps.registry.get(input.id), policy)
    if (!first.ok) return first
    const reg = first.reg
    // No explicit choice = every tool the organisation's list permits; an explicit choice may not go beyond it.
    const requested = input.allowedTools
      ? [...new Set(input.allowedTools)]
      : reg.tools.map((t) => t.name).filter((name) => toolRule(reg, policy, name) === null)
    if (requested.length === 0) {
      return input.allowedTools ? fail('invalid_input') : fail('policy_blocked', 'customMcp.toolNotListed')
    }
    const known = new Set(reg.tools.map((t) => t.name))
    if (requested.length > policy.maxTools || requested.some((name) => !known.has(name)))
      return fail('tool_not_allowed')
    if (requested.some((name) => toolRule(reg, policy, name) !== null)) {
      return fail('tool_not_allowed', 'customMcp.toolNotListed')
    }
    const chosen = reg.tools.filter((t) => requested.includes(t.name))
    const argsHash = enableDigest(reg, requested)
    const writes = chosen.some((t) => customToolEffectClass(t) !== 'read')
    const outcome = await deps.confirm.issue({
      ownerWebContentsId: input.ownerWebContentsId,
      opId: 'cmcp.enable',
      revision: deps.catalogRevision(),
      argsHash,
      effectClass: writes ? 'irreversible_write' : 'read',
      summary: `Enable ${reg.label}`.slice(0, 200),
      connectorLabel: 'Custom MCP',
      purpose: 'enable',
      details: [
        { label: 'Server', value: reg.label },
        {
          label: 'Endpoint host',
          value: targetLabel(reg.transport)
        },
        ...knowledgeLine(reg, chosen),
        ...chosen.map(toolLine)
      ]
    })
    if (!outcome.confirmed) return fail('not_approved')
    if (!writeGate.verify(outcome.approval, argsHash)) return fail('not_approved')

    // The card was open for a while: re-read everything and require that it is still exactly what the owner saw.
    await deps.refreshPolicy?.()
    const policyNow = deps.policy()
    const again = reviewable(await deps.registry.get(input.id), policyNow)
    if (!again.ok) return again
    if (requested.some((name) => toolRule(again.reg, policyNow, name) !== null)) {
      return fail('tool_not_allowed', 'customMcp.toolNotListed')
    }
    if (enableDigest(again.reg, requested) !== argsHash) return fail('review_required')
    const updated = await deps.registry.update(reg.id, (r) =>
      // A Disable, policy block or new catalog landed since the re-read stands: enable only exactly what the owner saw.
      (r.state !== 'review' && r.state !== 'stale_catalog') || enableDigest(r, requested) !== argsHash
        ? r
        : {
            ...r,
            state: 'enabled',
            health: 'unknown',
            allowedTools: requested,
            catalogRevision: r.catalogRevision + 1,
            policyDigest: policyDigest(policyNow),
            reviewToken: undefined,
            lastError: undefined,
            rule: undefined
          }
    )
    if (updated && updated.state !== 'enabled') return fail('review_required')
    if (updated) {
      remember(updated)
      audit('custom_mcp.registry', { serverId: updated.id, outcome: 'enabled', transport: updated.transport.kind })
    }
    return updated ? { ok: true, server: toView(updated) } : fail('not_found')
  }

  const opIdFor = (id: string, tool: string): string => `cmcp.${id}.${tool}`

  function buildExecutor(reg: Registration, scope: ConnectorAccountScope, signal?: AbortSignal) {
    /** Why the last wire call failed, when it has a typed refusal of its own. */
    let cause: CustomMcpRefusal | null = null
    /** An entra token could not be had: not the server's fault, so it never feeds the health counter. */
    let tokenFailed: { status?: 'expired' } | null = null
    remember(reg)
    const accountRef = deriveConnectorAccountRef(scope, 'custom-mcp', reg.id)
    const operations: ConnectorOperation[] = reg.tools
      .filter((t) => reg.allowedTools.includes(t.name))
      .map((t) => {
        const effectClass = customToolEffectClass(t)
        return {
          opId: opIdFor(reg.id, t.name),
          kind: 'custom-mcp' as const,
          effect:
            effectClass === 'read'
              ? ('read' as const)
              : effectClass === 'send'
                ? ('send' as const)
                : ('create' as const),
          effectClass,
          summary: `${reg.label}: ${t.name}`,
          scopes: [],
          input: boundedArgsSchema(t),
          output: OutputSchema
        }
      })
    const handlers: Record<string, ConnectorHandlers[string]> = {}
    for (const op of operations) {
      const tool = op.opId.slice(opIdFor(reg.id, '').length)
      handlers[op.opId] = async (input: never) => {
        const target = await targetFor(reg, deps.policy(), (f) => {
          cause = f.refusal
          tokenFailed = f.status ? { status: f.status } : {}
        })
        if (!target) return { ok: false }
        let result: Awaited<ReturnType<CustomMcpWire['callTool']>>
        try {
          result = await gate.run(
            reg.id,
            (sig) =>
              deps.wire.callTool(sig ? { ...target, signal: sig } : target, tool, input as Record<string, unknown>),
            signal
          )
        } catch (e) {
          // Neither a backoff refusal (the call never started) nor the caller's own cancel says anything about the
          // server, so neither may feed the health counter: return a failure with no health signal instead of throwing.
          if (e instanceof SessionBackoffError) {
            cause = 'probe_failed'
            return { ok: false }
          }
          if (signal?.aborted || e instanceof SessionAbortedError) {
            // An approved write whose request may already be out has an unknown outcome; never report it as a plain failure.
            const started = !(e instanceof SessionAbortedError)
            return op.effectClass !== 'read' && started ? { ok: false, refusal: 'effect_uncertain' } : { ok: false }
          }
          // Typed so the caller can say why; still a failed call (the executor records the failure).
          cause = stdioRefusal(e, reg.id)
            ? 'policy_blocked'
            : isResponseTooLarge(e)
              ? 'response_too_large'
              : isTlsInspectionError(e)
                ? 'tls_inspection'
                : null
          throw e
        }
        if (result.isError) return { ok: false }
        const parts = Array.isArray(result.content) ? result.content : []
        // Only text is carried across; anything else a server sends is dropped, and size caps are enforced by the output schema.
        const content = parts
          .filter((p): p is { type: 'text'; text: string } => !!p && p.type === 'text' && typeof p.text === 'string')
          .map((p) => ({ type: 'text' as const, text: p.text }))
        return { ok: true, output: { content } }
      }
    }
    const grants: ConnectorGrantSeam = {
      async check({ opId }) {
        const fresh = await deps.registry.get(reg.id)
        const policy = deps.policy()
        const tool = opId.slice(opIdFor(reg.id, '').length)
        const ok =
          !!fresh &&
          fresh.state === 'enabled' &&
          fresh.allowedTools.includes(tool) &&
          admits(fresh, policy) === null &&
          toolRule(fresh, policy, tool) === null &&
          fresh.policyDigest === policyDigest(policy)
        return ok ? 'granted' : 'stale'
      }
    }
    const accounts: ExecutorAccountResolver = {
      candidates: (kind) =>
        kind === 'custom-mcp'
          ? [
              {
                accountRef,
                label: reg.label.slice(0, 60),
                health: reg.state === 'enabled' ? 'healthy' : 'disconnected'
              }
            ]
          : [],
      isReady: (kind) => kind === 'custom-mcp' && reg.state === 'enabled' && reg.health !== 'failing',
      async observe(kind, _ref, signal) {
        if (kind !== 'custom-mcp') return false
        // The grant check's own `token_refresh_succeeded` precedes every call, so only a real success resets the count.
        if (signal === 'operation_succeeded') {
          failures.delete(reg.id)
          if (reg.health !== 'healthy') await deps.registry.update(reg.id, (r) => ({ ...r, health: 'healthy' }))
        } else if (signal === 'transient_failure' && !tokenFailed) {
          const count = (failures.get(reg.id) ?? 0) + 1
          failures.set(reg.id, count)
          if (count >= FAILING_AFTER) await deps.registry.update(reg.id, (r) => ({ ...r, health: 'failing' }))
        }
        return true
      }
    }
    const executor = createConnectorExecutor({
      catalog: createCatalogPublisher({ revision: reg.catalogRevision, operations }),
      handlers,
      grants,
      accounts,
      writeGate
      // The executor's own audit lines are not forwarded: each call is exactly one `custom_mcp.call` line.
    })
    return {
      executor,
      accountRef,
      revision: reg.catalogRevision,
      cause: () => cause,
      expired: () => (tokenFailed as { status?: 'expired' } | null)?.status
    }
  }

  const refusalOf = (reason: ConnectorRefusalReason): CustomMcpRefusal => REFUSAL_FOR[reason] ?? 'call_failed'
  const failed = (
    p: { cause(): CustomMcpRefusal | null; expired(): 'expired' | undefined },
    reason: ConnectorRefusalReason
  ) => fail(p.cause() ?? refusalOf(reason), undefined, p.expired())

  async function prepare(id: string, tool: string, signal?: AbortSignal) {
    const scope = deps.scope()
    if (!scope || !deps.registry.scopeKey()) return fail('auth_required')
    const reg = (await reconcile()).find((r) => r.id === id)
    if (!reg) return fail('not_found')
    if (reg.state === 'policy_blocked') return fail('policy_blocked', reg.rule)
    if (reg.state !== 'enabled') return fail('review_required')
    if (!reg.allowedTools.includes(tool)) return fail('tool_not_allowed')
    // Even a tool the owner enabled earlier is refused once the organisation's list no longer names it.
    const listRule = toolRule(reg, deps.policy(), tool)
    if (listRule) return fail('tool_not_allowed', listRule)
    return { ok: true as const, ...buildExecutor(reg, scope, signal), reg }
  }

  /**
   * Call one allowed tool (main-internal; no IPC or preload surface reaches it). Reads run now. Every other class
   * waits for the shared confirm card: main mints the proposal id and nonce, shows the tool, its effect class and
   * bounded previews of the argument values, and runs the call only on the owner's decision there.
   */
  async function callTool(input: CallInput): Promise<CustomMcpResponse<CallData>> {
    const started = now()
    // A throw out of the call path is a failed call and still writes its one line (the throw itself is rethrown).
    let result: CustomMcpResponse<CallData> = fail('call_failed')
    try {
      result = await runCall(input)
    } finally {
      let reg: Registration | undefined
      try {
        reg = (await deps.registry.get(input.id)) ?? undefined
      } catch {
        reg = undefined
      }
      const tool = reg?.tools.find((t) => t.name === input.tool)
      const output = result.ok ? (result.output as { content?: Array<{ text?: unknown }> } | undefined) : undefined
      audit('custom_mcp.call', {
        serverId: input.id,
        tool: input.tool,
        ...(tool ? { effect: customToolEffectClass(tool) } : {}),
        outcome: auditOutcome(result.ok ? null : result.error),
        ...(result.ok ? {} : { refusal: result.error }),
        reqBytes: safeBytes(input.args),
        respBytes: (output?.content ?? []).reduce(
          (n, p) => n + (typeof p?.text === 'string' ? Buffer.byteLength(p.text) : 0),
          0
        ),
        durationMs: Math.max(0, now() - started),
        ...(reg ? { transport: reg.transport.kind } : {})
      })
    }
    return result
  }

  async function runCall(input: CallInput): Promise<CustomMcpResponse<CallData>> {
    const prepared = await prepare(input.id, input.tool, input.signal)
    if (!prepared.ok) return prepared
    const opId = opIdFor(input.id, input.tool)
    const planned = prepared.executor.plan(opId, input.args)
    if (!planned.ok) return fail('tool_not_allowed')
    const tool = prepared.reg.tools.find((t) => t.name === input.tool)
    if (!tool) return fail('tool_not_allowed')
    const effectClass = customToolEffectClass(tool)
    if (effectClass === 'read') {
      const result = await prepared.executor.execute({
        opId,
        revision: planned.revision,
        input: input.args,
        accountRef: prepared.accountRef
      })
      if (result.ok) return { ok: true as const, effect: 'read' as const, output: result.output }
      return failed(prepared, result.reason)
    }
    const parsed = boundedArgsSchema(tool).safeParse(input.args)
    if (!parsed.success) return fail('invalid_input')
    // Without a window to draw the card in, nothing runs.
    if (input.ownerWebContentsId === undefined) return fail('not_approved')
    const stored = parsed.data as Record<string, unknown>
    const argsHash = writeArgsHash(opId, planned.revision, stored)
    // G97 (S-05): a call that cannot be taken back shows every argument in full, or is refused before any card.
    const irreversible = effectClass === 'send' || effectClass === 'irreversible_write'
    let previews: { args: ArgPreview[]; moreArgs: number }
    if (irreversible) {
      const full = fullArgs(stored, CONNECTOR_CONFIRM_MAX_DETAILS - 1)
      if (!full.ok) return fail('review_required')
      previews = { args: full.args, moreArgs: 0 }
    } else {
      previews = previewArgs(stored)
    }
    const outcome = await deps.confirm.issue({
      ownerWebContentsId: input.ownerWebContentsId,
      opId: opId.slice(0, 64),
      revision: deps.catalogRevision(),
      argsHash,
      effectClass,
      summary: `Run ${tool.name} on ${prepared.reg.label}`.slice(0, 200),
      connectorLabel: prepared.reg.label.slice(0, 60),
      details: [
        {
          label: 'Endpoint host',
          value: targetLabel(prepared.reg.transport)
        },
        ...previews.args.map((a) => ({
          label: `${a.key} (${a.length} characters)`.slice(0, 120),
          value: a.preview.slice(0, 2000)
        })),
        ...(previews.moreArgs > 0 ? [{ label: 'More arguments', value: `${previews.moreArgs} not shown` }] : [])
      ]
    })
    if (!outcome.confirmed) return fail('not_approved')

    // The registration may have changed while the card was open: prepare again and require the same catalog revision.
    const fresh = await prepare(input.id, input.tool, input.signal)
    if (!fresh.ok) return fresh
    if (fresh.revision !== planned.revision) return fail('catalog_changed')
    const result = await fresh.executor.execute({
      opId,
      revision: planned.revision,
      input: stored,
      accountRef: fresh.accountRef,
      approval: outcome.approval
    })
    if (!result.ok) return failed(fresh, result.reason)
    return {
      ok: true as const,
      effect: 'create' as const,
      output: result.output,
      observation: result.receipt?.observation ?? ''
    }
  }

  /** The G64 seam: what class a custom tool has. Unknown is an irreversible write; server hints can only raise it. */
  function classify(input: McpEffectInput): ConnectorEffectClass {
    return raiseWithHints(classes.get(input.connectionKind)?.get(input.toolName) ?? 'irreversible_write', input)
  }

  return {
    draft,
    refresh: async (id: string): Promise<CustomMcpResponse<{ server: CustomMcpView }>> => {
      if (!deps.registry.scopeKey()) return fail('auth_required')
      return probeAndReview(id)
    },
    list: async (): Promise<CustomMcpResponse<{ servers: CustomMcpView[] }>> => {
      if (!deps.registry.scopeKey()) return fail('auth_required')
      return { ok: true, servers: (await reconcile()).map(toView) }
    },
    disable: async (id: string): Promise<CustomMcpResponse<{ server: CustomMcpView }>> => {
      const updated = await deps.registry.update(id, (r) => ({ ...r, state: 'disabled', reviewToken: undefined }))
      if (updated) {
        remember(updated)
        audit('custom_mcp.registry', { serverId: updated.id, outcome: 'disabled', transport: updated.transport.kind })
      }
      return updated ? { ok: true, server: toView(updated) } : fail('not_found')
    },
    remove: async (id: string): Promise<CustomMcpResponse> => {
      classes.delete(id)
      const removed = await deps.registry.remove(id)
      if (removed) audit('custom_mcp.registry', { serverId: id, outcome: 'removed' })
      return removed ? { ok: true } : fail('not_found')
    },
    requestEnable,
    callTool,
    classify,
    /** Owner signed out: switch the scope's registrations off. Pending cards are revoked by the broker itself. */
    async onRevoked(scope: ConnectorAccountScope): Promise<void> {
      await deps.registry.disableAll(scope)
      classes.clear()
    },
    reconcile
  }
}

export type CustomMcpService = ReturnType<typeof createCustomMcpService>
