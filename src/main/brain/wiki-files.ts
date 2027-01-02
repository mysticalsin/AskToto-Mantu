/**
 * The files under wiki/: the fixed pages, and whose each file is. wiki/ sits in the person's own meetings folder, so
 * a file is deleted or replaced only after it was read and recognised as generated. One that cannot be read here
 * (cloud-only, locked) is left alone and reported, so the removal is tried again.
 */
import { lstat, readdir, rmdir, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { Settings } from '@shared/ipc'
import type { EntityKind } from '@shared/brain'
import { parse } from '../features/meetings/meeting-document'
import { classifyAll, storageAt } from '../infra/storage/meetings-storage'
import { currentMark } from '../memory-partition/item-owner'
import { resolveMeetingsFolder } from '../transcripts'
import { listEntities, slugify } from './store'

export const KIND_DIR: Record<EntityKind, string> = { person: 'people', account: 'accounts', deal: 'deals' }
export const WIKI_DIRS = [...Object.values(KIND_DIR), 'meetings']
export const WIKI_ROOT_DOCS = ['index.md', 'AGENTS.md', 'README.md', 'CLAUDE.md'] as const

/** `wiki/` for the owner of the existing data; every other account publishes into a folder of its own beside it. */
export function wikiDir(s: Settings): string {
  return join(resolveMeetingsFolder(s), `wiki${currentMark()}`)
}

let publishSetting: (() => boolean) | null = null
/** Reads the setting as it is now. A publisher holds a settings snapshot that can predate the person's change. */
export function setLivePublishSetting(read: (() => boolean) | null): void {
  publishSetting = read
}
export const publishingRevoked = (): boolean => publishSetting?.() === false
export const publishingConfirmed = (): boolean => publishSetting?.() === true

export const AI_NOTICE = '> AI-generated summary \u2014 verify before relying.\n'

export const AGENTS_MD = `---
type: brain-agents-contract
title: "AGENTS.md \u2014 how to read this corpus"
aliases: []
tags: [agents-contract]
updated: ""
ai_generated: true
generated_by: "asktoto"
---

# AGENTS.md \u2014 how to read this corpus

${AI_NOTICE}
This folder (\`wiki/\`) is a plaintext, machine-generated mirror of Métis's meeting-intelligence brain:
CRM-corrected accounts, people, deals, and per-meeting note cards. Nothing here is a raw transcript \u2014
every fact is derived, and every value carries its source.

## File schema

- \`accounts/<id>.md\`, \`people/<id>.md\`, \`deals/<id>.md\` \u2014 one page per entity: current facts, a
  meeting timeline, open commitments, and a changelog of prior values.
- \`meetings/<slug>.md\` \u2014 one recap-derived note card per meeting: TL;DR, decisions, action items,
  linked entities. Never contains verbatim transcript lines.
- \`index.md\` \u2014 the corpus entrypoint: recent meetings + top entities by activity.

## Frontmatter fields

Every page carries \`type\`, \`title\`, \`aliases\`, \`tags\`, \`updated\` (or \`date\` for a meeting card),
\`ai_generated: true\`, and \`generated_by\` (the asktoto app version that wrote it) \u2014 an EU AI Act
Article 50 marking. Entity pages also carry \`resource\`, a relative path to the underlying JSON record.

## Navigation rules

Follow the relative markdown links between pages (never \`[[wikilinks]]\`). Start from \`index.md\` for
an overview, or jump straight to an entity/meeting page if you already have its id.

## Human vs. AI provenance

A "Current facts" row shows a value only once it is human-verified/-pinned/-edited, or the extraction was
tagged EXTRACTED; anything weaker reads "not established" \u2014 never a guessed figure. A row's Source column
either cites the meeting it came from, reads "edited by you" for a human-entered value, or reads "source not recorded". Treat every
page here as a derived summary to verify, not a source of record \u2014 the linked \`resource\` JSON and the
original meeting are the ground truth.
`

export const README_MD = `# wiki/ \u2014 Métis meeting intelligence (plaintext mirror)

${AI_NOTICE}
This folder is a machine-generated, plaintext mirror of Métis's meeting-intelligence brain, published
here so Dust and other agents can read the CRM-corrected truth even while the raw transcripts stay
encrypted. See \`AGENTS.md\` for the full file schema and navigation rules, or start at \`index.md\`.

Nothing in this folder is a verbatim transcript. Meetings flagged confidential in Métis are excluded
from every page here.
`

// The "handshake" a user hands to Claude (or any assistant): a single, self-contained entry doc addressed
// to the assistant that says what this folder is, how it is organized, and how to USE it as the user's
// second brain, including proactively surfacing next steps. Point Claude at this folder (a Claude Project,
// Claude Desktop, or a synced-folder connector) and this file orients it in one read.
export const CLAUDE_MD = `# CLAUDE.md \u2014 read this folder as my second brain

${AI_NOTICE}
Hi Claude. This folder is my **Métis second brain**: a plaintext, always-current mirror of my meeting
intelligence \u2014 the people I meet, the accounts and deals I am working, the commitments made, and a note
card for every meeting. It is published here so you can read it directly and act as my second brain.

## Start here
- \`index.md\` \u2014 the entrypoint: recent meetings plus the most active people, accounts, and deals.
- \`AGENTS.md\` \u2014 the full file schema, provenance rules, and navigation rules. Read it once.
- \`meetings/<slug>.md\` \u2014 one note card per meeting (TL;DR, decisions, action items, linked entities).
- \`people/<id>.md\`, \`accounts/<id>.md\`, \`deals/<id>.md\` \u2014 one page per entity, with a timeline, open
  commitments, and a changelog of prior values.

## How to help me
Use this corpus to answer questions about my meetings, relationships, and deals, and \u2014 proactively \u2014 to
surface **next steps**: open commitments that are aging, deals that have gone quiet, follow-ups I promised,
and the single most useful thing to do next. Ground every claim in the specific meeting or entity page it
came from (cite the file). Anything marked "not established" is not yet a fact \u2014 flag it, never guess a
number. Nothing here is a raw transcript; every value is derived and carries its source, so treat these
pages as summaries to verify against the linked records, not the source of record. Meetings I flagged
confidential are already excluded from this folder.
`

// ── Ownership ────────────────────────────────────────────────────────────────────────────────────────

type Page = { kind: 'absent' | 'theirs' | 'unreadable' } | { kind: 'generated'; text: string }

const PAGE_FILE = /\.md(\.[0-9a-f]{12}\.tmp)?$/

function isGenerated(text: string): boolean {
  const plain = text.replace(/\r\n/g, '\n')
  if (plain === README_MD || plain === CLAUDE_MD) return true
  return !!parse(plain)?.lines.some((line) => /^generated_by: "asktoto[/"]/.test(line))
}

async function readPage(path: string): Promise<Page> {
  try {
    if (!(await lstat(path)).isFile()) return { kind: 'theirs' }
    const read = await storageAt(dirname(path)).read(basename(path))
    if (read.status !== 'ok') return { kind: 'unreadable' }
    const text = Buffer.from(read.bytes).toString('utf8')
    return isGenerated(text) ? { kind: 'generated', text } : { kind: 'theirs' }
  } catch (error) {
    return { kind: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : 'unreadable' }
  }
}

/** What is at a path the publisher is about to write: only nothing, or a page of its own, may be written. */
export async function pageKind(path: string): Promise<Page['kind']> {
  return (await readPage(path)).kind
}

const remove = (path: string): Promise<boolean> =>
  unlink(path).then(
    () => true,
    (error: NodeJS.ErrnoException) => error.code === 'ENOENT'
  )

const resourceId = (text: string): string | undefined =>
  /^resource: "\.\.\/\.\.\/\.brain\/entities\/\w+\/(.+)\.json"\r?$/m.exec(text)?.[1]

/** Removes one generated page. False when it could not be read or removed; a person's file is not a failure.
 *  `onlyEntity` leaves a page that describes another entity than its name says: a renamed or conflict copy. */
export async function removeGeneratedPage(path: string, onlyEntity?: string): Promise<boolean> {
  const page = await readPage(path)
  if (page.kind === 'generated') {
    return onlyEntity !== undefined && resourceId(page.text) !== onlyEntity ? true : remove(path)
  }
  return page.kind !== 'unreadable'
}

/** Every page file under wiki/, by folder ('' is the root). `failed` counts folders that cannot be listed.
 *  Each folder gets one cloud check here, so the reads that follow find their answer: checked page by page, each
 *  one would start its own process on Windows. */
export async function listPages(s: Settings): Promise<{ pages: Array<{ dir: string; name: string }>; failed: number }> {
  const pages: Array<{ dir: string; name: string }> = []
  let failed = 0
  for (const dir of ['', ...WIKI_DIRS]) {
    try {
      const folder = join(wikiDir(s), dir)
      const names = (await readdir(folder)).filter((name) => PAGE_FILE.test(name))
      await classifyAll(storageAt(folder), names)
      pages.push(...names.map((name) => ({ dir, name })))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') failed += 1
    }
  }
  return { pages, failed }
}

/** Whether a generated page sits under the name the publisher gives it. A renamed or sync conflict copy does not. */
function hasOwnName(s: Settings, dir: string, name: string, text: string): boolean {
  if (name.endsWith('.tmp')) return true // our own half-finished write
  if (!dir) return (WIKI_ROOT_DOCS as readonly string[]).includes(name)
  const stem = name.slice(0, -3)
  if (dir === 'meetings') {
    const source = [...text.matchAll(/^Original meeting: \[(.+)\]\(\.\.\/\.\.\/.+\)\r?$/gm)].pop()?.[1]
    return !!source && slugify(basename(source)) === stem
  }
  const kind = (Object.keys(KIND_DIR) as EntityKind[]).find((k) => KIND_DIR[k] === dir) as EntityKind
  return resourceId(text) === stem || listEntities(s, kind).includes(stem)
}

/**
 * Removes the generated pages, then the folders left empty. Called when publishing is turned off, and with `copies`
 * by "Delete all Métis data": only that also takes renamed and sync conflict copies, since turning publishing off
 * deletes no meeting. `ok` is false while a file that may be ours is still there. `stop` ends the run early.
 */
export async function removeWiki(
  s: Settings,
  opts: { copies?: boolean; stop?: () => boolean } = {}
): Promise<{ ok: boolean }> {
  const found = await listPages(s)
  let ok = found.failed === 0
  for (const { dir, name } of found.pages) {
    if (opts.stop?.()) return { ok }
    const path = join(wikiDir(s), dir, name)
    const page = await readPage(path)
    if (page.kind === 'unreadable') ok = false
    else if (page.kind === 'generated' && (opts.copies || hasOwnName(s, dir, name, page.text)))
      ok = (await remove(path)) && ok
  }
  // rmdir refuses a folder that still holds anything.
  for (const dir of [...WIKI_DIRS, '']) await rmdir(join(wikiDir(s), dir)).catch(() => undefined)
  return { ok }
}

/**
 * A meeting was deleted or made confidential: removes every generated page that still cites it, renamed and sync
 * conflict copies included. Run after the pages were written again without it. Returns how many could not be checked
 * or removed.
 */
export async function removePagesCiting(s: Settings, file: string): Promise<number> {
  const cites = [`meetings/${slugify(basename(file))}.md)`, `(../../${basename(file)})`]
  const found = await listPages(s)
  let failed = found.failed
  for (const { dir, name } of found.pages) {
    const path = join(wikiDir(s), dir, name)
    const page = await readPage(path)
    if (page.kind === 'unreadable') failed += 1
    else if (page.kind === 'generated' && cites.some((c) => page.text.includes(c)) && !(await remove(path))) failed += 1
  }
  return failed
}
