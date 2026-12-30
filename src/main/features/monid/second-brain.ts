import { access, mkdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { localDay } from '@shared/brain-decision-labels'
import type { Settings } from '@shared/ipc'
import type {
  MonidCompanySnapshot,
  MonidMeetingPrepResult,
  MonidPersonSnapshot,
  MonidSecondBrainSyncResult
} from '@shared/monid-prep'
import { isSuppressed } from '../../brain/forget-suppress'
import { slugifyConcept } from '../../brain/foundation/slug'
import { ensureDataSource, writePerson } from '../../brain/foundation/writer'
import { expandHome } from '../../settings/settings-set-guards'
import { getSettings } from '../../store'

export interface SecondBrainSyncOptions {
  foundationRoot: string | null
  vaultRoot?: string | null
  nowIso?: string
  settings?: Settings
}

function yamlQuoted(raw: string): string {
  const clean = raw
    .replace(/[\r\n]+/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, "'")
    .trim()
  return `"${clean}"`
}

function safeMarkdownHttpsUrl(raw: string | null | undefined): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const u = new URL(trimmed)
    if (u.protocol !== 'https:') return null
    const href = u.href.slice(0, 400)
    if (/[\s()<>[\]]/.test(href)) return null
    return href
  } catch {
    return null
  }
}

function personOneLine(p: MonidPersonSnapshot): string {
  const bits: string[] = []
  if (p.headline) bits.push(p.headline)
  else if (p.title && p.company) bits.push(`${p.title} at ${p.company}`)
  else if (p.title) bits.push(p.title)
  if (p.seniority) bits.push(`Seniority: ${p.seniority}`)
  if (p.location) bits.push(p.location)
  if (p.linkedinUrl) bits.push(`LinkedIn: ${p.linkedinUrl}`)
  return bits.join(' | ').slice(0, 400)
}

function renderCompanyBlock(c: MonidCompanySnapshot): string[] {
  const lines: string[] = [`### ${c.name}`, '']
  if (c.tagline) lines.push(`- Tagline: ${c.tagline}`)
  if (c.industry) lines.push(`- Industry: ${c.industry}`)
  if (c.employeeCount != null || c.companySize) {
    const size = c.employeeCount != null ? `${c.employeeCount.toLocaleString('en-US')} employees` : c.companySize
    lines.push(`- Size: ${size}`)
  }
  if (c.headquarters) lines.push(`- Headquarters: ${c.headquarters}`)
  if (c.ticker) lines.push(`- Ticker: ${c.ticker}`)
  if (c.linkedinUrl) lines.push(`- LinkedIn: ${c.linkedinUrl}`)
  if (c.techStack.length > 0) lines.push(`- Tech stack: ${c.techStack.slice(0, 12).join(', ')}`)
  if (c.specialties.length > 0) lines.push(`- Specialties: ${c.specialties.slice(0, 8).join(', ')}`)
  if (c.recentPosts.length > 0) {
    lines.push('', '#### Recent company LinkedIn posts', '')
    for (const post of c.recentPosts) {
      const dateBit = post.publishedAt ? ` (${post.publishedAt.slice(0, 10)})` : ''
      const safePostUrl = safeMarkdownHttpsUrl(post.url)
      const linkBit = safePostUrl ? ` [link](${safePostUrl})` : ''
      lines.push(`- ${post.text}${dateBit}${linkBit}`)
    }
  }
  return lines
}

function renderPersonBlock(p: MonidPersonSnapshot): string[] {
  const lines: string[] = [`### ${p.name}`, '']
  if (p.headline) lines.push(`- Headline: ${p.headline}`)
  if (p.title || p.company) lines.push(`- Current role: ${[p.title, p.company].filter(Boolean).join(' at ')}`)
  if (p.seniority || p.department) {
    lines.push(`- Scope: ${[p.seniority, p.department].filter(Boolean).join(', ')}`)
  }
  if (p.tenureStart) lines.push(`- In role since: ${p.tenureStart}`)
  if (p.location) lines.push(`- Location: ${p.location}`)
  if (p.linkedinUrl) lines.push(`- LinkedIn: ${p.linkedinUrl}`)
  if (p.summary) lines.push(`- Bio: ${p.summary}`)
  if (p.pastRoles.length > 0) {
    lines.push(
      `- Career history: ${p.pastRoles
        .map((r) => `${r.title} at ${r.company}${r.period ? ` (${r.period})` : ''}`)
        .join('; ')}`
    )
  }
  if (p.education.length > 0) lines.push(`- Education: ${p.education.join('; ')}`)
  if (p.recentPosts.length > 0) {
    lines.push('- Recent LinkedIn posts:')
    for (const post of p.recentPosts) lines.push(`  - ${post}`)
  }
  return lines
}

/**
 * Renders a vault-compliant work-context Markdown note (no PII like phone/personal email, no secrets, no em dashes).
 */
export function renderSecondBrainPrepNote(prep: MonidMeetingPrepResult, nowIso: string): string {
  const dateStr = localDay(new Date(nowIso))
  const account = prep.company?.name ?? 'external'
  const attendees = prep.people.map((p) => yamlQuoted(p.name)).join(', ')
  const lines: string[] = [
    '---',
    'source: metis-monid',
    'source_agent: metis',
    `created: ${yamlQuoted(nowIso)}`,
    'type: meeting-prep',
    `account: ${yamlQuoted(account)}`,
    `subject: ${yamlQuoted(prep.subject)}`,
    `attendees: [${attendees}]`,
    `monid_cost_usd: ${prep.estimatedCostUsd}`,
    '---',
    '',
    `> Source: Metis Monid 360 Prep · ${dateStr}`,
    '',
    `# Meeting Prep: ${prep.subject}`,
    '',
    '## Company snapshot',
    '',
    ...(prep.company ? renderCompanyBlock(prep.company) : ['No external company profile resolved yet.']),
    '',
    '## Who is in the room',
    ''
  ]
  if (prep.people.length === 0) {
    lines.push('No external attendee profiles resolved yet.')
  } else {
    for (const p of prep.people) {
      lines.push(...renderPersonBlock(p), '')
    }
  }
  return `${lines.join('\n').trimEnd()}\n`
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await access(p)
    return true
  } catch {
    return false
  }
}

async function pickNonCollidingPath(dir: string, baseSlug: string): Promise<string> {
  let candidate = join(dir, `${baseSlug}.md`)
  if (!(await fileExists(candidate))) return candidate
  for (let v = 2; v <= 50; v++) {
    candidate = join(dir, `${baseSlug}-v${v}.md`)
    if (!(await fileExists(candidate))) return candidate
  }
  return join(dir, `${baseSlug}-${Date.now()}.md`)
}

/**
 * Syncs a Monid 360 prep snapshot into:
 * 1. Metis Brain Foundation (`people/<slug>.md` + data source registration, non-destructive).
 * 2. Optional Obsidian Second Brain vault (`00_Inbox/from-metis/meeting-prep/YYYY-MM-DD-<slug>.md`, never overwrites).
 */
export async function syncPrepToSecondBrain(
  prep: MonidMeetingPrepResult,
  options: SecondBrainSyncOptions
): Promise<MonidSecondBrainSyncResult> {
  const nowIso = options.nowIso ?? new Date().toISOString()
  const foundationPeoplePaths: string[] = []

  let suppressionSettings: Settings | null = options.settings ?? null
  if (!suppressionSettings) {
    try {
      suppressionSettings = getSettings()
    } catch {
      suppressionSettings = null
    }
  }
  const personIsSuppressed = (name: string): boolean => {
    if (!suppressionSettings || !name.trim()) return false
    try {
      return isSuppressed(suppressionSettings, name)
    } catch {
      return false
    }
  }
  const allowedPeople = prep.people.filter((person) => !personIsSuppressed(person.name))
  const sanitizedPrep: MonidMeetingPrepResult =
    allowedPeople.length === prep.people.length ? prep : { ...prep, people: allowedPeople }

  if (options.foundationRoot) {
    await ensureDataSource(options.foundationRoot, 'monid-linkedin', 'Monid LinkedIn 360', 'https://api.monid.ai')
    for (const person of sanitizedPrep.people) {
      const desc = personOneLine(person)
      const res = await writePerson(options.foundationRoot, {
        name: person.name,
        description: desc || undefined,
        now: nowIso
      })
      if (res.ok) foundationPeoplePaths.push(res.path)
    }
  }

  let vaultNotePath: string | null = null
  const rawVault = options.vaultRoot?.trim() ?? ''
  const trimmedVault = expandHome(rawVault)
  if (trimmedVault) {
    if (!isAbsolute(trimmedVault)) {
      return {
        ok: false,
        foundationPeoplePaths,
        vaultNotePath: null,
        error: 'Second Brain vault path must be an absolute directory path.'
      }
    }
    const absVault = resolve(trimmedVault)
    const targetDir = join(absVault, '00_Inbox', 'from-metis', 'meeting-prep')
    try {
      await mkdir(targetDir, { recursive: true })
      const dateStr = localDay(new Date(nowIso))
      const slug =
        slugifyConcept(sanitizedPrep.company?.name || sanitizedPrep.subject || 'meeting-prep') || 'meeting-prep'
      const content = renderSecondBrainPrepNote(sanitizedPrep, nowIso)
      for (let attempt = 0; attempt < 5; attempt++) {
        const targetPath = await pickNonCollidingPath(targetDir, `${dateStr}-${slug}`)
        try {
          await writeFile(targetPath, content, { encoding: 'utf8', flag: 'wx' })
          vaultNotePath = targetPath
          break
        } catch (err) {
          if ((err as NodeJS.ErrnoException)?.code === 'EEXIST' && attempt < 4) continue
          throw err
        }
      }
    } catch (err) {
      return {
        ok: false,
        foundationPeoplePaths,
        vaultNotePath: null,
        error: err instanceof Error ? err.message.slice(0, 180) : 'Could not write Second Brain vault note.'
      }
    }
  }

  if (foundationPeoplePaths.length === 0 && !vaultNotePath) {
    if (options.foundationRoot && prep.people.length > 0 && allowedPeople.length === 0) {
      return { ok: true, foundationPeoplePaths: [], vaultNotePath: null }
    }
    return {
      ok: false,
      foundationPeoplePaths: [],
      vaultNotePath: null,
      error: 'No Metis Brain folder or Second Brain vault path is configured.'
    }
  }

  return { ok: true, foundationPeoplePaths, vaultNotePath }
}
