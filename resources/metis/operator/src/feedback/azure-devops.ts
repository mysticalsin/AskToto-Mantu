/**
 * Azure DevOps work-item draft for a validated feedback report. `fetch` is injected.
 * Nothing is sent until createWorkItem runs, and only to dev.azure.com.
 */
import { redactUpstreamSnippet } from '../redact'

export const ADO_CALL_TIMEOUT_MS = 20_000

const ADO_HOST = 'dev.azure.com'
const PATH_NAME = /^[A-Za-z0-9._ -]{1,64}$/
const TYPE_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/
const FILE_NAME = /^[A-Za-z0-9._-]{1,80}$/
const SEVERITY = ['1 - Critical', '2 - High', '3 - Medium', '4 - Low'] as const

export interface AdoEnv {
  ADO_ORG?: string
  ADO_PROJECT?: string
  ADO_AREA_PATH?: string
  ADO_BUG_TYPE?: string
  ADO_FEATURE_TYPE?: string
  ADO_FACTORY_TAG?: string
  OPERATOR_PUBLIC_URL?: string
  ADO_PAT?: string
}

export interface AdoConfig {
  org: string
  project: string
  areaPath: string
  bugType: string
  featureType: string
  factoryTag: string
  publicUrl: string
  pat: string
}

export interface WorkItemReport {
  id: string
  appVersion: string
  platform: string
  arch: string
  osVersion: string
}

export interface WorkItemInput {
  type: 'bug' | 'feature'
  title: string
  description: string
  severity: number
  factory: boolean
}

export interface WorkItemAttachment {
  fileName: string
  bytes: Uint8Array
}

export type WorkItemOp = { op: 'add'; path: string; value: unknown }
export type WorkItemResult = { ok: true; id: number; url: string } | { ok: false; error: string }

export function adoConfig(env: AdoEnv): AdoConfig | null {
  const org = pathName(env.ADO_ORG)
  const project = pathName(env.ADO_PROJECT)
  const pat = secret(env.ADO_PAT)
  const publicUrl = publicHttps(env.OPERATOR_PUBLIC_URL)
  const bugType = workItemType(env.ADO_BUG_TYPE, 'Bug')
  const featureType = workItemType(env.ADO_FEATURE_TYPE, 'User Story')
  const factoryTag = workItemType(env.ADO_FACTORY_TAG, 'metis-factory')
  const areaPath = area(env.ADO_AREA_PATH)
  if (!org || !project || !pat || !publicUrl || !bugType || !featureType || !factoryTag || areaPath == null) {
    return null
  }
  return { org, project, areaPath, bugType, featureType, factoryTag, publicUrl, pat }
}

/** The draft patch. This function does not call the network. */
export function buildWorkItemPatch(
  report: WorkItemReport,
  input: WorkItemInput,
  cfg: AdoConfig,
  attachmentUrls: readonly string[]
): WorkItemOp[] {
  const bug = input.type !== 'feature'
  const text = richText(input.description, report)
  const patch: WorkItemOp[] = [
    { op: 'add', path: '/fields/System.Title', value: oneLine(input.title) },
    {
      op: 'add',
      path: bug ? '/fields/Microsoft.VSTS.TCM.ReproSteps' : '/fields/System.Description',
      value: text
    }
  ]
  const severity = SEVERITY[input.severity - 1]
  if (bug && severity) patch.push({ op: 'add', path: '/fields/Microsoft.VSTS.Common.Severity', value: severity })
  if (input.severity >= 1 && input.severity <= 4) {
    patch.push({ op: 'add', path: '/fields/Microsoft.VSTS.Common.Priority', value: input.severity })
  }
  if (cfg.areaPath) patch.push({ op: 'add', path: '/fields/System.AreaPath', value: cfg.areaPath })
  const tags = input.factory ? `metis-feedback; ${cfg.factoryTag}` : 'metis-feedback'
  patch.push({ op: 'add', path: '/fields/System.Tags', value: tags })
  patch.push({
    op: 'add',
    path: '/relations/-',
    value: { rel: 'Hyperlink', url: `${cfg.publicUrl}/#feedback/${encodeURIComponent(report.id)}` }
  })
  for (const url of attachmentUrls) {
    if (!safeAdoUrl(url)) continue
    patch.push({ op: 'add', path: '/relations/-', value: { rel: 'AttachedFile', url } })
  }
  return patch
}

export async function createWorkItem(args: {
  report: WorkItemReport
  input: WorkItemInput
  cfg: AdoConfig
  attachments: readonly WorkItemAttachment[]
  fetchImpl: typeof fetch
  timeoutMs?: number
}): Promise<WorkItemResult> {
  const timeoutMs = args.timeoutMs ?? ADO_CALL_TIMEOUT_MS
  const typeName = args.input.type === 'feature' ? args.cfg.featureType : args.cfg.bugType
  const uploaded: string[] = []
  for (const attachment of args.attachments) {
    if (!FILE_NAME.test(attachment.fileName)) return fail(args.cfg.pat)
    const endpoint = attachmentEndpoint(args.cfg, attachment.fileName)
    if (!endpoint) return fail(args.cfg.pat)
    const response = await adoCall(
      args.fetchImpl,
      endpoint,
      {
        method: 'POST',
        headers: adoHeaders(args.cfg.pat, 'application/octet-stream'),
        body: bytesBody(attachment.bytes)
      },
      timeoutMs,
      args.cfg.pat
    )
    if (!response.ok) return response
    const linked = readAttachmentUrl(response.text, args.cfg.pat)
    if ('error' in linked) return { ok: false, error: linked.error }
    uploaded.push(linked.url)
  }
  const endpoint = workItemEndpoint(args.cfg, typeName)
  if (!endpoint) return fail(args.cfg.pat)
  const patch = buildWorkItemPatch(args.report, args.input, args.cfg, uploaded)
  const created = await adoCall(
    args.fetchImpl,
    endpoint,
    {
      method: 'POST',
      headers: adoHeaders(args.cfg.pat, 'application/json-patch+json'),
      body: JSON.stringify(patch)
    },
    timeoutMs,
    args.cfg.pat
  )
  if (!created.ok) return created
  const id = readWorkItemId(created.text)
  if (id == null) return fail(args.cfg.pat)
  const url = editEndpoint(args.cfg, id)
  if (!url) return fail(args.cfg.pat)
  return { ok: true, id, url }
}

function pathName(value: string | undefined): string | null {
  const text = (value ?? '').trim()
  if (!PATH_NAME.test(text) || text === '.' || text === '..') return null
  return text
}

function workItemType(value: string | undefined, fallback: string): string | null {
  const text = (value ?? '').trim()
  if (!text) return fallback
  if (!TYPE_NAME.test(text) || text.includes('..') || text.includes('/') || text.includes('\\')) return null
  return text
}

function secret(value: string | undefined): string | null {
  const text = (value ?? '').trim()
  if (!text || /[\r\n\u0000]/.test(text)) return null
  return text
}

function area(value: string | undefined): string | null {
  const text = (value ?? '').trim()
  if (!text) return ''
  if (text.length > 256 || /[\r\n\u0000-\u001f\u007f]/.test(text)) return null
  return text
}

function publicHttps(value: string | undefined): string | null {
  const raw = (value ?? '').trim()
  if (!raw.startsWith('https://')) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username || url.password || !url.hostname) return null
  const path = url.pathname.replace(/\/+$/, '')
  return `${url.origin}${path}`
}

function oneLine(value: string): string {
  return value
    .replace(/[\r\n\t\u0000-\u001f\u007f]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim()
    .slice(0, 255)
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function richText(description: string, report: WorkItemReport): string {
  const body = escapeHtml(description).replace(/\r\n|\r|\n/g, '<br>')
  const footer = escapeHtml(
    `Métis ${report.appVersion}, ${report.platform} ${report.osVersion}, ${report.arch}. Report ${report.id}.`
  )
  return `${body}<br><br>${footer}`
}

function adoUrl(segments: readonly string[]): URL | null {
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null
  const url = new URL(`https://${ADO_HOST}/${segments.map((segment) => encodeURIComponent(segment)).join('/')}`)
  const got: string[] = []
  for (const part of url.pathname.split('/').filter(Boolean)) {
    try {
      got.push(decodeURIComponent(part))
    } catch {
      return null
    }
  }
  if (got.length !== segments.length) return null
  for (let i = 0; i < segments.length; i += 1) if (got[i] !== segments[i]) return null
  return url
}

function attachmentEndpoint(cfg: AdoConfig, fileName: string): string | null {
  const url = adoUrl([cfg.org, cfg.project, '_apis', 'wit', 'attachments'])
  if (!url) return null
  url.searchParams.set('fileName', fileName)
  url.searchParams.set('api-version', '7.1')
  return url.toString()
}

/** Azure DevOps 7.1 requires a literal `$` before the work item type. */
function workItemEndpoint(cfg: AdoConfig, typeName: string): string | null {
  const url = adoUrl([cfg.org, cfg.project, '_apis', 'wit', 'workitems'])
  if (!url) return null
  return `${url.origin}${url.pathname}/$${encodeURIComponent(typeName)}?api-version=7.1`
}

function editEndpoint(cfg: AdoConfig, id: number): string | null {
  const url = adoUrl([cfg.org, cfg.project, '_workitems', 'edit', String(id)])
  return url ? url.toString() : null
}

function adoHeaders(pat: string, contentType: string): Headers {
  const headers = new Headers()
  headers.set('authorization', `Basic ${btoa(binary(`:${pat}`))}`)
  headers.set('content-type', contentType)
  headers.set('accept', 'application/json')
  return headers
}

function binary(value: string): string {
  const bytes = new TextEncoder().encode(value)
  let out = ''
  for (const byte of bytes) out += String.fromCharCode(byte)
  return out
}

function scrubTicketError(text: string, pat: string): string {
  const token = btoa(binary(`:${pat}`))
  const secrets = [pat, token].filter((item) => item.length >= 4)
  const scrubbed = redactUpstreamSnippet(text, secrets)
  if (!scrubbed || scrubbed.includes(pat) || (token && scrubbed.includes(token))) {
    return 'Azure DevOps refused the work item.'
  }
  return scrubbed
}

function fail(pat: string): { ok: false; error: string } {
  return { ok: false, error: scrubTicketError('Azure DevOps refused the work item.', pat) }
}

function safeAdoUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.hostname === ADO_HOST && !url.username && !url.password
  } catch {
    return false
  }
}

function bytesBody(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const body = new Uint8Array(bytes.byteLength)
  body.set(bytes)
  return body
}

type AdoCallResult = { ok: true; text: string } | { ok: false; error: string }

async function adoCall(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  pat: string
): Promise<AdoCallResult> {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return fail(pat)
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== ADO_HOST) return fail(pat)
  const signal = AbortSignal.timeout(timeoutMs)
  try {
    const response = await fetchImpl(url, { ...init, redirect: 'manual', signal })
    const text = await response.text()
    if (response.status >= 300 && response.status < 400) {
      return { ok: false, error: scrubTicketError('Azure DevOps redirected the work item call.', pat) }
    }
    if (response.status < 200 || response.status >= 300) {
      const fallback = `Azure DevOps returned ${response.status}.`
      return { ok: false, error: scrubTicketError(text.trim() ? text : fallback, pat) }
    }
    return { ok: true, text }
  } catch (error) {
    const name = error instanceof Error ? error.name : ''
    if (name === 'AbortError' || name === 'TimeoutError') return { ok: false, error: 'Azure DevOps timed out.' }
    return fail(pat)
  }
}

function readAttachmentUrl(text: string, pat: string): { url: string } | { error: string } {
  let data: unknown
  try {
    data = JSON.parse(text) as unknown
  } catch {
    return { error: scrubTicketError(text, pat) }
  }
  const url = data && typeof data === 'object' ? (data as { url?: unknown }).url : undefined
  if (typeof url !== 'string' || !safeAdoUrl(url)) return { error: 'Azure DevOps refused the work item.' }
  return { url }
}

function readWorkItemId(text: string): number | null {
  try {
    const data = JSON.parse(text) as { id?: unknown }
    const id = data?.id
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) return null
    return id
  } catch {
    return null
  }
}
