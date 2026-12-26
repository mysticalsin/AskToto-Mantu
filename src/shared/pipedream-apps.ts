/**
 * Curated Pipedream Remote MCP app catalog, routing header builder, and tool prioritizer.
 * Pure shared helpers with no Node or Electron imports so main, preload, and renderer share one source of truth.
 */

export const PIPEDREAM_MCP_ENDPOINT = 'https://remote.mcp.pipedream.net'
export const PIPEDREAM_OAUTH_MCP_ENDPOINT = 'https://mcp.pipedream.net/v2'
export const PIPEDREAM_CONNECT_URL = 'https://mcp.pipedream.net'
export const PIPEDREAM_PORTAL_URL = 'https://mcp.pipedream.com'
export const PIPEDREAM_APP_SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,39}$/
export const PIPEDREAM_MAX_APPS = 16

export type PipedreamAppCategory = 'Messaging' | 'Docs' | 'CRM' | 'Issues' | 'Tasks' | 'Code'

export interface PipedreamAppEntry {
  readonly slug: string
  readonly name: string
  readonly category: PipedreamAppCategory
  readonly hint: string
}

export const PIPEDREAM_CURATED_APPS: readonly PipedreamAppEntry[] = [
  { slug: 'slack', name: 'Slack', category: 'Messaging', hint: 'Post recaps and updates to channels' },
  { slug: 'notion', name: 'Notion', category: 'Docs', hint: 'Create meeting pages and database items' },
  { slug: 'linear', name: 'Linear', category: 'Issues', hint: 'Create issues from action items' },
  { slug: 'hubspot', name: 'HubSpot', category: 'CRM', hint: 'Log meeting notes and deal updates' },
  { slug: 'salesforce', name: 'Salesforce', category: 'CRM', hint: 'Update accounts, opportunities, and tasks' },
  { slug: 'jira', name: 'Jira', category: 'Issues', hint: 'Open tickets with owners and due dates' },
  { slug: 'confluence', name: 'Confluence', category: 'Docs', hint: 'Publish recaps to team spaces' },
  { slug: 'google_docs', name: 'Google Docs', category: 'Docs', hint: 'Append notes to shared documents' },
  { slug: 'google_sheets', name: 'Google Sheets', category: 'Docs', hint: 'Add action items as spreadsheet rows' },
  {
    slug: 'microsoft_teams',
    name: 'Microsoft Teams',
    category: 'Messaging',
    hint: 'Share summaries in project channels'
  },
  { slug: 'asana', name: 'Asana', category: 'Tasks', hint: 'Assign follow-up tasks to teammates' },
  { slug: 'airtable', name: 'Airtable', category: 'Tasks', hint: 'Write structured records to a base' },
  { slug: 'github', name: 'GitHub', category: 'Code', hint: 'Open issues and comment on pull requests' },
  { slug: 'trello', name: 'Trello', category: 'Tasks', hint: 'Add cards to project boards' }
] as const

const CURATED_BY_SLUG = new Map<string, PipedreamAppEntry>(PIPEDREAM_CURATED_APPS.map((app) => [app.slug, app]))

/** Normalize a user-typed Pipedream app slug, returning null when it does not match the safe slug contract. */
export function normalizePipedreamAppSlug(raw: string): string | null {
  const normalized = raw.trim().toLowerCase().replace(/\s+/g, '_')
  return PIPEDREAM_APP_SLUG_RE.test(normalized) ? normalized : null
}

/** Human-friendly display label for a curated or custom Pipedream app slug. */
export function pipedreamAppDisplayName(slug: string): string {
  const curated = CURATED_BY_SLUG.get(slug)
  if (curated) return curated.name
  return slug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(' ')
}

/** Filter curated apps by name, slug, category, or hint. Empty query returns the full catalog. */
export function filterPipedreamApps(query: string): readonly PipedreamAppEntry[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return PIPEDREAM_CURATED_APPS
  return PIPEDREAM_CURATED_APPS.filter(
    (app) =>
      app.name.toLowerCase().includes(needle) ||
      app.slug.toLowerCase().includes(needle) ||
      app.category.toLowerCase().includes(needle) ||
      app.hint.toLowerCase().includes(needle)
  )
}

export interface PipedreamHeaderInput {
  readonly projectId?: string
  readonly environment?: string
  readonly externalUserId?: string
  readonly apps?: readonly string[]
}

const VALID_ENVIRONMENTS = new Set(['production', 'development'])

/** Build optional Pipedream Remote MCP routing headers, omitting empty or invalid values. */
export function buildPipedreamExtraHeaders(input: PipedreamHeaderInput): Record<string, string> {
  const headers: Record<string, string> = {}
  const projectId = input.projectId?.trim()
  if (projectId) headers['x-pd-project-id'] = projectId
  const env = input.environment?.trim().toLowerCase()
  if (env && VALID_ENVIRONMENTS.has(env)) headers['x-pd-environment'] = env
  const externalUserId = input.externalUserId?.trim()
  if (externalUserId) headers['x-pd-external-user-id'] = externalUserId
  if (input.apps && input.apps.length > 0) {
    const clean: string[] = []
    const seen = new Set<string>()
    for (const raw of input.apps) {
      const slug = normalizePipedreamAppSlug(raw)
      if (!slug || seen.has(slug)) continue
      seen.add(slug)
      clean.push(slug)
      if (clean.length >= PIPEDREAM_MAX_APPS) break
    }
    if (clean.length > 0) headers['x-pd-app-slug'] = clean.join(',')
  }
  return headers
}

export interface PrioritizedPipedreamTool {
  readonly name: string
  readonly appSlug: string | null
  readonly label: string
  readonly matched: boolean
}

function toolMatchesSlug(toolLower: string, slug: string): boolean {
  const forms = slug.includes('_') ? [slug, slug.replace(/_/g, '-')] : [slug]
  for (const form of forms) {
    if (toolLower === form) return true
    if (
      toolLower.startsWith(`${form}-`) ||
      toolLower.startsWith(`${form}_`) ||
      toolLower.startsWith(`${form}.`) ||
      toolLower.startsWith(`${form}:`)
    ) {
      return true
    }
  }
  return false
}

/**
 * Group and sort discovered Pipedream MCP tools so tools belonging to the user's selected apps come first
 * with human-friendly app labels, while keeping unmatched tools selectable as fallback.
 */
export function prioritizePipedreamTools(
  tools: readonly string[],
  selectedApps: readonly string[]
): PrioritizedPipedreamTool[] {
  const selected: string[] = []
  const seen = new Set<string>()
  for (const raw of selectedApps) {
    const slug = normalizePipedreamAppSlug(raw)
    if (slug && !seen.has(slug)) {
      seen.add(slug)
      selected.push(slug)
    }
  }

  const buckets = new Map<string, PrioritizedPipedreamTool[]>()
  for (const slug of selected) buckets.set(slug, [])
  const rest: PrioritizedPipedreamTool[] = []

  for (const name of tools) {
    const lower = name.toLowerCase()
    const matchedSlug = selected.find((slug) => toolMatchesSlug(lower, slug)) ?? null
    if (matchedSlug) {
      buckets.get(matchedSlug)?.push({
        name,
        appSlug: matchedSlug,
        label: `${pipedreamAppDisplayName(matchedSlug)} · ${name}`,
        matched: true
      })
      continue
    }
    const curatedSlug = PIPEDREAM_CURATED_APPS.find((app) => toolMatchesSlug(lower, app.slug))?.slug ?? null
    rest.push({
      name,
      appSlug: curatedSlug,
      label: curatedSlug ? `${pipedreamAppDisplayName(curatedSlug)} · ${name}` : name,
      matched: false
    })
  }

  const ordered: PrioritizedPipedreamTool[] = []
  for (const slug of selected) {
    const group = buckets.get(slug)
    if (group) ordered.push(...group)
  }
  ordered.push(...rest)
  return ordered
}

/** Browser URL for linking or managing a Pipedream MCP app account. */
export function pipedreamAppAccountUrl(appSlug?: string): string {
  const slug = appSlug ? normalizePipedreamAppSlug(appSlug) : null
  return slug ? `${PIPEDREAM_PORTAL_URL}/?app=${encodeURIComponent(slug)}` : PIPEDREAM_PORTAL_URL
}

/** True only for HTTPS URLs hosted on pipedream.com or pipedream.net with no embedded credentials. */
export function isTrustedPipedreamUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim())
    if (parsed.protocol !== 'https:') return false
    if (parsed.username || parsed.password) return false
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
    return (
      host === 'pipedream.com' ||
      host.endsWith('.pipedream.com') ||
      host === 'pipedream.net' ||
      host.endsWith('.pipedream.net')
    )
  } catch {
    return false
  }
}
