import { join } from 'node:path'
import { isVaultEscape } from './contain'
import { repairBrain } from './health'
import { appendLog, rebuildIndexes } from './indexes'
import { exists, losslessText, replaceText, withRootLock, writeText } from './io'
import { decisionFileName, meetingFileName, slugifyConcept } from './slug'
import {
  assignBody,
  assignFields,
  frontFields,
  headingTitle,
  linkBetween,
  looksConfidential,
  markdownTargets,
  pageBody,
  refusalError,
  renderPage,
  sectionLines,
  setSection
} from './text'

export type WriteResult = { ok: true; path: string } | { ok: false; error: string }

export interface PersonInput {
  name: string
  description?: string
  aliases?: string[]
  now?: string
}

export interface DecisionInput {
  title: string
  date: string
  who?: string
  why?: string
}

export interface MeetingInput {
  title: string
  date: string
  summary: string
  people: { name: string }[]
  organization?: { name: string }
  project?: { name: string }
  decisions?: DecisionInput[]
  now?: string
  confidential?: boolean
  storeConfidential?: boolean
}

function stamp(now?: string): string {
  return now && !Number.isNaN(Date.parse(now)) ? now : new Date().toISOString()
}

async function locked(root: string, fn: () => Promise<WriteResult>): Promise<WriteResult> {
  try {
    return await withRootLock(root, fn)
  } catch (err) {
    if (isVaultEscape(err)) return { ok: false, error: 'link' }
    throw err
  }
}

function pageFields(type: string, title: string, extra: Record<string, string>): Record<string, string> {
  return { type, title, ...extra }
}

async function upsertBacklink(
  root: string,
  rel: string,
  heading: string,
  label: string,
  target: string
): Promise<void> {
  const abs = join(root, rel)
  const current = await losslessText(abs)
  if (current == null) return
  const body = pageBody(current)
  const existing = sectionLines(body, heading)
  const href = linkBetween(rel, target)
  const row = `- [${label}](${href})`
  const have = new Set(markdownTargets(existing.join('\n')))
  const kept = existing.filter((line) => line.trim().length > 0)
  const lines = have.has(href) ? kept : [...kept, row]
  const nextBody = setSection(body.trim() ? body : `# ${headingTitle(body) || label}\n`, heading, lines)
  const fields = frontFields(current)
  const patch: Record<string, string> = {}
  if (!fields.type) patch.type = typeForRel(rel)
  if (!fields.title) patch.title = headingTitle(nextBody) || label
  await commitExisting(abs, current, assignBody(current, nextBody, patch))
}

async function commitExisting(abs: string, current: string, next: string): Promise<void> {
  if (current === next) return
  await replaceText(abs, next)
}

function replaceSummary(body: string, summary: string): string {
  const lines = body.split('\n')
  let start = -1
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    start = i
    break
  }
  if (start < 0) return `${body.trimEnd()}\n\n${summary}\n`
  let end = start + 1
  while (end < lines.length && lines[end].trim() && !lines[end].startsWith('#')) end += 1
  return `${[...lines.slice(0, start), summary, ...lines.slice(end)].join('\n').trimEnd()}\n`
}

function mergeLinkSection(body: string, additions: string[]): string {
  const existing = sectionLines(body, 'Links').filter((line) => line.trim().length > 0)
  const have = new Set(markdownTargets(existing.join('\n')))
  const extra = additions.filter((line) => markdownTargets(line).every((target) => !have.has(target)))
  return setSection(body, 'Links', [...existing, ...extra])
}

function typeForRel(rel: string): string {
  if (rel.startsWith('people/')) return 'person'
  if (rel.startsWith('organizations/')) return 'organization'
  if (rel.startsWith('projects/')) return 'project'
  if (rel.startsWith('decisions/')) return 'decision'
  if (rel.startsWith('meetings/')) return 'meeting'
  if (rel.startsWith('sources/')) return 'data-source'
  return 'topic'
}

async function ensureEntity(
  root: string,
  folder: string,
  type: string,
  name: string,
  now: string,
  description = ''
): Promise<string> {
  const rel = `${folder}/${slugifyConcept(name)}.md`
  if (!(await exists(join(root, rel)))) {
    const fields = pageFields(type, name, { description, timestamp: now })
    const body = `# ${name}\n\n${description ? `${description}\n` : ''}`
    await writeText(join(root, rel), renderPage(fields, setSection(setSection(body, 'Meetings', []), 'Decisions', [])))
  }
  return rel
}

async function finish(root: string, now: string, kind: string, rel: string): Promise<void> {
  await appendLog(root, `${now} ${kind} ${rel}`)
  // The repairs end with the indexes. Where they may not run, the indexes are still brought up to date.
  if (!(await repairBrain(root).catch(() => false))) await rebuildIndexes(root)
}

export async function writePerson(root: string, input: PersonInput): Promise<WriteResult> {
  const name = input.name.trim()
  if (!name) return { ok: false, error: 'title' }
  const blocked = refusalError(`${name}\n${input.description ?? ''}`)
  if (blocked) return { ok: false, error: blocked }
  return locked(root, async () => {
    const now = stamp(input.now)
    const rel = await ensureEntity(root, 'people', 'person', name, now, input.description?.trim() ?? '')
    if (input.aliases?.length) {
      const abs = join(root, rel)
      const text = await losslessText(abs)
      if (text != null) {
        await commitExisting(abs, text, assignFields(text, { aliases: input.aliases.join(', ') }))
      }
    }
    await finish(root, now, 'person', rel)
    return { ok: true, path: rel }
  })
}

export async function writeMeeting(root: string, input: MeetingInput): Promise<WriteResult> {
  const title = input.title.trim()
  if (!title) return { ok: false, error: 'title' }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) return { ok: false, error: 'date' }
  const joined = [title, input.summary, ...(input.decisions ?? []).map((d) => d.title)].join('\n')
  const blocked = refusalError(joined)
  if (blocked) return { ok: false, error: blocked }
  const confidential = input.confidential === true || looksConfidential(joined)
  const store = confidential && input.storeConfidential === true
  return locked(root, async () => {
    const now = stamp(input.now)
    const rel = `meetings/${meetingFileName(input.date, title)}`
    const people: { name: string; rel: string }[] = []
    for (const person of input.people) {
      const personName = person.name.trim()
      if (!personName) continue
      people.push({ name: personName, rel: await ensureEntity(root, 'people', 'person', personName, now) })
    }
    let orgRel = ''
    if (input.organization?.name.trim()) {
      orgRel = await ensureEntity(root, 'organizations', 'organization', input.organization.name.trim(), now)
    }
    let projectRel = ''
    if (input.project?.name.trim()) {
      projectRel = await ensureEntity(root, 'projects', 'project', input.project.name.trim(), now)
    }
    const decisionRels: { title: string; rel: string }[] = []
    for (const decision of input.decisions ?? []) {
      const decisionTitle = decision.title.trim()
      if (!decisionTitle) continue
      const dRel = `decisions/${decisionFileName(decision.date || input.date, decisionTitle)}`
      if (!(await exists(join(root, dRel)))) {
        const fields = pageFields('decision', decisionTitle, { timestamp: now })
        const who = decision.who?.trim() ? `Who: ${decision.who.trim()}` : ''
        const why = decision.why?.trim() ? `Why: ${decision.why.trim()}` : ''
        const body = [`# ${decisionTitle}`, '', who, why].filter((line) => line !== '').join('\n')
        await writeText(join(root, dRel), renderPage(fields, `${body}\n`))
      }
      decisionRels.push({ title: decisionTitle, rel: dRel })
    }
    const summary = confidential && !store ? 'Reference only.' : input.summary.trim()
    const links = [
      ...people.map((person) => `- Person: [${person.name}](${linkBetween(rel, person.rel)})`),
      ...(orgRel && input.organization
        ? [`- Organization: [${input.organization.name.trim()}](${linkBetween(rel, orgRel)})`]
        : []),
      ...(projectRel && input.project
        ? [`- Project: [${input.project.name.trim()}](${linkBetween(rel, projectRel)})`]
        : []),
      ...decisionRels.map((decision) => `- Decision: [${decision.title}](${linkBetween(rel, decision.rel)})`)
    ]
    const meetingAbs = join(root, rel)
    const existingText = await losslessText(meetingAbs)
    if (existingText == null) {
      if (!(await exists(meetingAbs))) {
        const fields = pageFields('meeting', title, {
          description: summary,
          timestamp: now,
          ...(confidential ? { confidential: 'true' } : {})
        })
        const body = `# ${title}\n\n${summary}\n\n## Links\n${links.join('\n')}\n`
        await writeText(meetingAbs, renderPage(fields, body))
      }
    } else {
      const fields = frontFields(existingText)
      const patch: Record<string, string> = {}
      if (fields.type !== 'meeting') patch.type = 'meeting'
      if (!fields.title) patch.title = title
      let body = pageBody(existingText)
      if (!body.trim()) body = `# ${title}\n`
      const redacting = confidential && !store
      if (redacting) {
        patch.confidential = 'true'
        patch.description = 'Reference only.'
        body = replaceSummary(body, 'Reference only.')
      } else if (summary.length > (fields.description ?? '').length) {
        patch.description = summary
        body = replaceSummary(body, summary)
      }
      if (!fields.timestamp) patch.timestamp = now
      const next = assignBody(existingText, mergeLinkSection(body, links), patch)
      await commitExisting(meetingAbs, existingText, next)
    }
    for (const person of people) {
      await upsertBacklink(root, person.rel, 'Meetings', title, rel)
      for (const decision of decisionRels) {
        await upsertBacklink(root, person.rel, 'Decisions', decision.title, decision.rel)
      }
    }
    if (orgRel) await upsertBacklink(root, orgRel, 'Meetings', title, rel)
    if (projectRel) await upsertBacklink(root, projectRel, 'Meetings', title, rel)
    await finish(root, now, 'meeting', rel)
    return { ok: true, path: rel }
  })
}

export async function ensureDataSource(root: string, slug: string, title: string, resource: string): Promise<void> {
  try {
    await withRootLock(root, async () => {
      const rel = `sources/${slugifyConcept(slug)}.md`
      if (await exists(join(root, rel))) return
      const now = new Date().toISOString()
      const fields = pageFields('data-source', title, { resource, timestamp: now, description: resource })
      await writeText(join(root, rel), renderPage(fields, `# ${title}\n\n${resource}\n`))
      await appendLog(root, `${now} data-source ${rel}`)
      await rebuildIndexes(root)
    })
  } catch (err) {
    if (!isVaultEscape(err)) throw err
  }
}
