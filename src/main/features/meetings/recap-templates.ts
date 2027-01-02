/**
 * Recap templates: 5 built-in Mantu meeting templates (Topics, 1:1, SteerCo,
 * RFP / Bid, Discovery), deterministic keyword matcher, and async fs/promises
 * persistence for user custom templates.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import {
  RecapTemplateSchema,
  SaveRecapTemplateInputSchema,
  type RecapTemplate,
  type SaveRecapTemplateInput
} from '@shared/meeting-workflows'

export const BUILT_IN_RECAP_TEMPLATES: readonly RecapTemplate[] = Object.freeze([
  {
    id: 'topics',
    name: 'Topics',
    description: 'General topic-grouped recap for everyday meetings.',
    sections: ['Key Topics', 'Decisions', 'Action Items', 'Open Questions'],
    matchKeywords: [],
    builtIn: true
  },
  {
    id: 'one-on-one',
    name: '1:1',
    description: 'Manager or peer check-in focused on progress, blockers, and growth.',
    sections: ['Updates & Wins', 'Blockers & Support', 'Feedback & Growth', 'Action Items'],
    matchKeywords: ['1:1', '1-1', '1on1', 'one on one', 'catch up', 'check-in', 'weekly sync'],
    builtIn: true
  },
  {
    id: 'steerco',
    name: 'SteerCo',
    description: 'Executive steering committee summary centered on decisions and risks.',
    sections: ['Executive Status', 'Decisions Made', 'Risks & Mitigations', 'Budget & Timeline', 'Next Milestones'],
    matchKeywords: ['steerco', 'steering', 'comex', 'excom', 'board', 'qbr', 'governance'],
    builtIn: true
  },
  {
    id: 'rfp-bid',
    name: 'RFP / Bid',
    description: 'Pre-sales and bid review capturing client needs, win themes, and red flags.',
    sections: [
      'Client Objectives',
      'Scope & Requirements',
      'Win Themes & Differentiators',
      'Commercial & Timeline',
      'Risks & Red Flags',
      'Next Steps'
    ],
    matchKeywords: ['rfp', 'rfi', 'bid', 'proposal', 'tender', 'go/no-go', 'pricing review'],
    builtIn: true
  },
  {
    id: 'discovery',
    name: 'Discovery',
    description: 'Client qualification and discovery focused on pain points and buying process.',
    sections: [
      'Current State & Pain Points',
      'Desired Outcomes',
      'Stakeholders & Buying Process',
      'Constraints & Budget',
      'Follow-Up Actions'
    ],
    matchKeywords: ['discovery', 'qualification', 'intro call', 'scoping', 'kickoff', 'demo'],
    builtIn: true
  }
])

const BUILT_IN_IDS = new Set(BUILT_IN_RECAP_TEMPLATES.map((t) => t.id))

const CustomTemplatesFileSchema = z.object({
  version: z.literal(1),
  templates: z.array(RecapTemplateSchema)
})

// Its own file, so a choice made before templates reached the prompt (kept only by the window) never applies.
const ChoiceFileSchema = z.object({ version: z.literal(1), id: z.string().min(1).max(80) })

let chosen: RecapTemplate | null = null

/** The template the person picked for recaps. Null: each recap keeps its meeting mode's layout. */
export function chosenRecapTemplate(): RecapTemplate | null {
  return chosen
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function keywordMatchesTitle(normalizedTitle: string, rawKeyword: string): boolean {
  const kw = rawKeyword.trim().toLowerCase()
  if (!kw) return false
  // Use word boundaries when keyword starts/ends with alphanumeric characters to avoid partial-word noise
  const startsWord = /^[a-z0-9]/.test(kw)
  const endsWord = /[a-z0-9]$/.test(kw)
  const pattern = `${startsWord ? '\\b' : ''}${escapeRegExp(kw)}${endsWord ? '\\b' : ''}`
  return new RegExp(pattern, 'i').test(normalizedTitle)
}

/**
 * Deterministically picks the best recap template for a meeting title.
 * Custom templates take precedence over built-ins on equal specificity;
 * longer keyword matches beat shorter ones; falls back to Topics.
 */
export function matchRecapTemplate(
  title: string,
  templates: readonly RecapTemplate[] = BUILT_IN_RECAP_TEMPLATES
): RecapTemplate {
  const normalized = title.trim().toLowerCase()
  const fallback = templates.find((t) => t.id === 'topics') ?? templates[0] ?? BUILT_IN_RECAP_TEMPLATES[0]
  if (!normalized) return fallback

  let best: { template: RecapTemplate; customBoost: number; keywordLen: number } | null = null

  for (const template of templates) {
    let bestLenForTemplate = 0
    for (const kw of template.matchKeywords) {
      if (keywordMatchesTitle(normalized, kw)) {
        bestLenForTemplate = Math.max(bestLenForTemplate, kw.trim().length)
      }
    }
    if (bestLenForTemplate === 0) continue

    const customBoost = template.builtIn ? 0 : 1
    if (
      !best ||
      bestLenForTemplate > best.keywordLen ||
      (bestLenForTemplate === best.keywordLen && customBoost > best.customBoost)
    ) {
      best = { template, customBoost, keywordLen: bestLenForTemplate }
    }
  }

  return best?.template ?? fallback
}

async function atomicWriteJson(filePath: string, payload: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${randomUUID()}.tmp`
  await writeFile(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  await rename(tmpPath, filePath)
}

export interface RecapTemplateStore {
  list(): Promise<RecapTemplate[]>
  save(input: SaveRecapTemplateInput): Promise<RecapTemplate>
  remove(id: string): Promise<boolean>
  match(title: string): Promise<RecapTemplate>
  choose(id: string | null): Promise<RecapTemplate | null>
  chosen(): Promise<RecapTemplate | null>
}

/**
 * Async fs/promises store for user-defined custom recap templates, merged cleanly
 * with the 5 immutable built-in templates.
 */
export function createRecapTemplateStore(filePath: string): RecapTemplateStore {
  const readCustom = async (): Promise<RecapTemplate[]> => {
    try {
      const raw = await readFile(filePath, 'utf8')
      const parsed = CustomTemplatesFileSchema.safeParse(JSON.parse(raw))
      if (!parsed.success) return []
      return parsed.data.templates.filter((t) => !BUILT_IN_IDS.has(t.id)).map((t) => ({ ...t, builtIn: false }))
    } catch {
      return []
    }
  }

  const writeCustom = async (templates: RecapTemplate[]): Promise<void> => {
    await atomicWriteJson(filePath, { version: 1, templates })
  }

  const list = async (): Promise<RecapTemplate[]> => {
    const custom = await readCustom()
    return [...BUILT_IN_RECAP_TEMPLATES, ...custom]
  }

  const choicePath = join(dirname(filePath), 'recap-template-choice.json')
  const readChoice = async (): Promise<RecapTemplate | null> => {
    try {
      const { id } = ChoiceFileSchema.parse(JSON.parse(await readFile(choicePath, 'utf8')))
      chosen = (await list()).find((t) => t.id === id) ?? null
    } catch {
      chosen = null
    }
    return chosen
  }
  // Prime at boot, so the first recap after a restart already follows the choice.
  void readChoice()

  return {
    list,
    chosen: readChoice,

    async choose(id): Promise<RecapTemplate | null> {
      if (id === null) await rm(choicePath, { force: true })
      else if ((await list()).some((t) => t.id === id)) await atomicWriteJson(choicePath, { version: 1, id })
      return readChoice()
    },

    async save(rawInput): Promise<RecapTemplate> {
      const input = SaveRecapTemplateInputSchema.parse(rawInput)
      const id = input.id?.trim() || `custom-${randomUUID().slice(0, 8)}`
      if (BUILT_IN_IDS.has(id)) {
        throw new Error(`Cannot overwrite built-in recap template "${id}".`)
      }

      const nextTemplate: RecapTemplate = RecapTemplateSchema.parse({
        id,
        name: input.name,
        description: input.description,
        sections: input.sections,
        matchKeywords: input.matchKeywords,
        builtIn: false
      })

      const existing = await readCustom()
      const idx = existing.findIndex((t) => t.id === id)
      const updated = idx >= 0 ? existing.map((t, i) => (i === idx ? nextTemplate : t)) : [...existing, nextTemplate]
      await writeCustom(updated)
      await readChoice()
      return nextTemplate
    },

    async remove(id): Promise<boolean> {
      if (BUILT_IN_IDS.has(id)) return false
      const existing = await readCustom()
      const filtered = existing.filter((t) => t.id !== id)
      if (filtered.length === existing.length) return false
      await writeCustom(filtered)
      await readChoice()
      return true
    },

    async match(title): Promise<RecapTemplate> {
      const all = await list()
      return matchRecapTemplate(title, all)
    }
  }
}
