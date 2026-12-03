/**
 * Centralized GitHub Issues dispatcher for validated Métis feedback tickets.
 * Mirrors `azure-devops.ts` so Operator can route in-app bug reports and feature requests
 * straight into a centralized GitHub Issues queue TODAY (with `agent-ready` / `metis-factory`
 * labels for autonomous agent pickup) and seamlessly mirror or switch to Azure DevOps later.
 *
 * Security invariants:
 * - Only ever talks to `https://api.github.com/repos/<owner>/<repo>/issues`.
 * - Bounded 20s timeout; tokens are never logged or echoed in error responses.
 * - Strictly validates owner/repo slugs and strips control characters from titles/labels.
 */
import { redactUpstreamSnippet } from '../redact'
import type { WorkItemInput, WorkItemReport, WorkItemResult } from './azure-devops'

export const GITHUB_CALL_TIMEOUT_MS = 20_000

const GITHUB_API_HOST = 'https://api.github.com'
const REPO_SLUG = /^[A-Za-z0-9_.-]{1,100}$/
const LABEL_SAFE = /^[A-Za-z0-9:._ -]{1,50}$/

export interface GitHubIssueEnv {
  GITHUB_ISSUES_OWNER?: string
  GITHUB_ISSUES_REPO?: string
  GITHUB_ISSUES_TOKEN?: string
  GITHUB_FACTORY_LABEL?: string
  OPERATOR_PUBLIC_URL?: string
}

export interface GitHubIssueConfig {
  owner: string
  repo: string
  token: string
  factoryLabel: string
  publicUrl: string
}

function cleanSlug(raw: string | undefined): string | null {
  const s = (raw ?? '').trim()
  return s && REPO_SLUG.test(s) && s !== '.' && s !== '..' ? s : null
}

function cleanLabel(raw: string | undefined, fallback: string): string | null {
  const s = (raw ?? fallback).trim()
  return s && LABEL_SAFE.test(s) ? s : null
}

function cleanPublicHttps(raw: string | undefined): string | null {
  const s = (raw ?? '').trim()
  if (!s) return null
  try {
    const u = new URL(s)
    if (u.protocol !== 'https:' || u.username || u.password) return null
    return u.href.replace(/\/+$/, '')
  } catch {
    return null
  }
}

export function githubIssueConfig(env: GitHubIssueEnv): GitHubIssueConfig | null {
  const owner = cleanSlug(env.GITHUB_ISSUES_OWNER)
  const repo = cleanSlug(env.GITHUB_ISSUES_REPO)
  const token = (env.GITHUB_ISSUES_TOKEN ?? '').trim()
  const factoryLabel = cleanLabel(env.GITHUB_FACTORY_LABEL, 'agent-ready')
  const publicUrl = cleanPublicHttps(env.OPERATOR_PUBLIC_URL)
  if (!owner || !repo || !token || !factoryLabel || !publicUrl) return null
  return { owner, repo, token, factoryLabel, publicUrl }
}

function oneLine(raw: string, maxLen = 200): string {
  return raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
}

function platformLabel(platform: string): string {
  const p = platform.toLowerCase()
  if (p === 'darwin' || p.includes('mac')) return 'platform:mac'
  if (p === 'win32' || p.includes('win')) return 'platform:win'
  return 'platform:other'
}

export function buildGitHubIssuePayload(
  report: WorkItemReport,
  input: WorkItemInput,
  cfg: GitHubIssueConfig
): { title: string; body: string; labels: string[] } {
  const isBug = input.type !== 'feature'
  const severity = Math.max(1, Math.min(4, Math.floor(input.severity || 3)))
  const prefix = isBug ? '[Bug]' : '[Feature]'
  const title = oneLine(`${prefix} ${input.title}`)
  const labels = [
    'metis-feedback',
    isBug ? 'bug' : 'enhancement',
    platformLabel(report.platform),
    `severity:p${severity}`
  ]
  if (input.factory) {
    labels.push(cfg.factoryLabel, 'metis-factory')
  }

  const operatorLink = `${cfg.publicUrl}/#feedback/${encodeURIComponent(report.id)}`
  const machineMeta = {
    schema: 'metis.ticket.v1',
    reportId: report.id,
    type: input.type,
    mode: isBug ? 'fix-bug' : 'build-feature',
    severity,
    appVersion: report.appVersion,
    platform: report.platform,
    arch: report.arch,
    osVersion: report.osVersion,
    factory: input.factory,
    operatorUrl: operatorLink
  }

  const body = [
    '## Summary',
    '',
    input.description.trim() || '(No description provided.)',
    '',
    '## Environment',
    '',
    `- **Report ID:** \`${report.id}\``,
    `- **App Version:** \`${report.appVersion}\``,
    `- **Platform:** \`${report.platform}/${report.arch}\``,
    `- **OS Version:** \`${report.osVersion}\``,
    `- **Severity:** \`P${severity}\``,
    `- **Operator Diagnostics:** ${operatorLink}`,
    '',
    '## Agent Intake Metadata',
    '',
    '```json',
    JSON.stringify(machineMeta, null, 2),
    '```',
    ''
  ].join('\n')

  return { title, body, labels: [...new Set(labels)] }
}

export async function createGitHubIssue(args: {
  report: WorkItemReport
  input: WorkItemInput
  cfg: GitHubIssueConfig
  fetchImpl: typeof fetch
  timeoutMs?: number
}): Promise<WorkItemResult> {
  const payload = buildGitHubIssuePayload(args.report, args.input, args.cfg)
  const url = `${GITHUB_API_HOST}/repos/${encodeURIComponent(args.cfg.owner)}/${encodeURIComponent(args.cfg.repo)}/issues`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), args.timeoutMs ?? GITHUB_CALL_TIMEOUT_MS)
  try {
    const res = await args.fetchImpl(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${args.cfg.token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'metis-operator-feedback',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    })
    if (!res.ok) {
      const snippet = redactUpstreamSnippet(await res.text().catch(() => ''))
      return { ok: false, error: `GitHub issue creation failed (HTTP ${res.status}): ${snippet}` }
    }
    const json = (await res.json().catch(() => null)) as { number?: unknown; html_url?: unknown } | null
    const id = typeof json?.number === 'number' && Number.isSafeInteger(json.number) ? json.number : 0
    const htmlUrl = typeof json?.html_url === 'string' && json.html_url.startsWith('https://github.com/') ? json.html_url : ''
    if (!id || !htmlUrl) {
      return { ok: false, error: 'GitHub issue response missing number or html_url.' }
    }
    return { ok: true, id, url: htmlUrl }
  } catch {
    return { ok: false, error: 'GitHub issue creation timed out or failed.' }
  } finally {
    clearTimeout(timer)
  }
}
