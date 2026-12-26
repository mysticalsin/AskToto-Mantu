/**
 * Current brain files and where a migration would put them.
 * Engine JSON stays put: the live store still reads it. Concept files become typed pages.
 */
export type LegacyKind =
  | 'person'
  | 'organization'
  | 'project'
  | 'decision'
  | 'meeting'
  | 'topic'
  | 'data-source'
  | 'engine'
  | 'unknown'

export interface LegacyConcept {
  type: LegacyKind
  folder?: string
}

const ENGINE = new Set([
  'index.json',
  'graph.json',
  'corrections.json',
  'forgotten.json',
  'human-marks.json',
  'deal-decisions.json',
  'second-pass.json',
  'consolidate-state.json'
])

const RULES: { re: RegExp; type: LegacyKind; folder: string }[] = [
  { re: /^entities\/person\/[^/]+\.json$/, type: 'person', folder: 'people' },
  { re: /^entities\/account\/[^/]+\.json$/, type: 'organization', folder: 'organizations' },
  { re: /^entities\/deal\/[^/]+\.json$/, type: 'project', folder: 'projects' },
  { re: /^people\/[^/]+\.md$/, type: 'person', folder: 'people' },
  { re: /^organizations\/[^/]+\.md$/, type: 'organization', folder: 'organizations' },
  { re: /^accounts\/[^/]+\.md$/, type: 'organization', folder: 'organizations' },
  { re: /^projects\/[^/]+\.md$/, type: 'project', folder: 'projects' },
  { re: /^deals\/[^/]+\.md$/, type: 'project', folder: 'projects' },
  { re: /^decisions\/[^/]+\.md$/, type: 'decision', folder: 'decisions' },
  { re: /^meetings\/[^/]+\.json$/, type: 'meeting', folder: 'meetings' },
  { re: /^meetings\/[^/]+\.md$/, type: 'meeting', folder: 'meetings' },
  { re: /^topics\/[^/]+\.md$/, type: 'topic', folder: 'topics' },
  { re: /^sources\/[^/]+\.md$/, type: 'data-source', folder: 'sources' }
]

export function legacyConceptKind(rel: string): LegacyConcept {
  const path = rel.replace(/\\/g, '/').replace(/^\.\//, '')
  const base = path.split('/').pop() ?? path
  if (!path.includes('/') && (ENGINE.has(base) || (base.startsWith('corrections') && base.endsWith('.json')))) {
    return { type: 'engine' }
  }
  for (const rule of RULES) {
    if (rule.re.test(path)) return { type: rule.type, folder: rule.folder }
  }
  return { type: 'unknown' }
}

export const FOUNDATION_FOLDERS = [
  'people',
  'organizations',
  'projects',
  'decisions',
  'meetings',
  'topics',
  'sources'
] as const

export const FOLDER_TYPE: Record<string, LegacyKind> = {
  people: 'person',
  organizations: 'organization',
  projects: 'project',
  decisions: 'decision',
  meetings: 'meeting',
  topics: 'topic',
  sources: 'data-source'
}

export function isEngineFile(rel: string): boolean {
  return legacyConceptKind(rel).type === 'engine'
}

/** JSON the live recall store still opens by path. Moving it would drop those records. */
export function isLiveStoreFile(rel: string): boolean {
  const path = rel.replace(/\\/g, '/').replace(/^\.\//, '')
  if (isEngineFile(path)) return true
  return (
    /^entities\/(person|account|deal)\/[^/]+\.json$/.test(path) || /^meetings\/[^/]+\.json$/.test(path)
  )
}
