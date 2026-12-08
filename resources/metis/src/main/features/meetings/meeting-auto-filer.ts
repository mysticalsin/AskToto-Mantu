/**
 * Deterministic priority auto-filing engine for meetings.
 *
 * Strict precedence: `person` > `company` > `series` > `title`.
 * Within the same match type, longer (more specific) patterns win, with
 * lexical rule id as final deterministic tie-breaker.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import {
  AutoFilingRuleSchema,
  SaveAutoFilingRuleInputSchema,
  type AutoFilingContext,
  type AutoFilingMatchType,
  type AutoFilingResolution,
  type AutoFilingRule,
  type SaveAutoFilingRuleInput
} from '@shared/meeting-workflows'

export const AUTO_FILING_PRIORITY: Readonly<Record<AutoFilingMatchType, number>> = Object.freeze({
  person: 4,
  company: 3,
  series: 2,
  title: 1
})

const RulesFileSchema = z.object({
  version: z.literal(1),
  rules: z.array(AutoFilingRuleSchema)
})

function normalize(value: string): string {
  return value.trim().toLowerCase()
}

function extractEmailDomains(attendees: readonly string[]): string[] {
  const domains: string[] = []
  for (const entry of attendees) {
    const match = entry.toLowerCase().match(/@([a-z0-9.-]+\.[a-z]{2,})/)
    if (match) domains.push(match[1])
  }
  return domains
}

function ruleMatchesContext(rule: AutoFilingRule, context: AutoFilingContext): boolean {
  const pattern = normalize(rule.pattern)
  if (!pattern) return false

  switch (rule.matchType) {
    case 'person': {
      return (context.attendees ?? []).some((attendee) => normalize(attendee).includes(pattern))
    }
    case 'company': {
      const explicitMatch = (context.companies ?? []).some((company) => normalize(company).includes(pattern))
      if (explicitMatch) return true
      const domains = extractEmailDomains(context.attendees ?? [])
      return domains.some((domain) => domain.includes(pattern))
    }
    case 'series': {
      const series = normalize(context.seriesName ?? '')
      return series.length > 0 && series.includes(pattern)
    }
    case 'title': {
      return normalize(context.title).includes(pattern)
    }
  }
}

/**
 * Pure auto-filing resolver enforcing `person > company > series > title`.
 */
export function resolveAutoFiling(
  context: AutoFilingContext,
  rules: readonly AutoFilingRule[]
): AutoFilingResolution {
  const matched = rules.filter((rule) => rule.enabled && ruleMatchesContext(rule, context))
  if (matched.length === 0) {
    return {
      matched: false,
      rule: null,
      targetFolder: null,
      tags: []
    }
  }

  matched.sort((a, b) => {
    const prioDiff = AUTO_FILING_PRIORITY[b.matchType] - AUTO_FILING_PRIORITY[a.matchType]
    if (prioDiff !== 0) return prioDiff
    const lenDiff = b.pattern.trim().length - a.pattern.trim().length
    if (lenDiff !== 0) return lenDiff
    return a.id.localeCompare(b.id)
  })

  const winner = matched[0]
  return {
    matched: true,
    rule: winner,
    targetFolder: winner.targetFolder,
    tags: [...winner.tags]
  }
}

async function atomicWriteJson(filePath: string, payload: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${randomUUID()}.tmp`
  await writeFile(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  await rename(tmpPath, filePath)
}

export interface AutoFilingRuleStore {
  list(): Promise<AutoFilingRule[]>
  save(input: SaveAutoFilingRuleInput): Promise<AutoFilingRule>
  remove(id: string): Promise<boolean>
  resolve(context: AutoFilingContext): Promise<AutoFilingResolution>
}

/**
 * Async fs/promises store for user-defined auto-filing rules.
 */
export function createAutoFilingRuleStore(filePath: string): AutoFilingRuleStore {
  const list = async (): Promise<AutoFilingRule[]> => {
    try {
      const raw = await readFile(filePath, 'utf8')
      const parsed = RulesFileSchema.safeParse(JSON.parse(raw))
      return parsed.success ? parsed.data.rules : []
    } catch {
      return []
    }
  }

  const writeRules = async (rules: AutoFilingRule[]): Promise<void> => {
    await atomicWriteJson(filePath, { version: 1, rules })
  }

  return {
    list,

    async save(rawInput): Promise<AutoFilingRule> {
      const input = SaveAutoFilingRuleInputSchema.parse(rawInput)
      const id = input.id?.trim() || `rule-${randomUUID().slice(0, 8)}`
      const nextRule: AutoFilingRule = AutoFilingRuleSchema.parse({
        id,
        matchType: input.matchType,
        pattern: input.pattern,
        targetFolder: input.targetFolder,
        tags: input.tags,
        enabled: input.enabled
      })

      const existing = await list()
      const idx = existing.findIndex((r) => r.id === id)
      const updated = idx >= 0 ? existing.map((r, i) => (i === idx ? nextRule : r)) : [...existing, nextRule]
      await writeRules(updated)
      return nextRule
    },

    async remove(id): Promise<boolean> {
      const existing = await list()
      const filtered = existing.filter((r) => r.id !== id)
      if (filtered.length === existing.length) return false
      await writeRules(filtered)
      return true
    },

    async resolve(context): Promise<AutoFilingResolution> {
      const rules = await list()
      return resolveAutoFiling(context, rules)
    }
  }
}
