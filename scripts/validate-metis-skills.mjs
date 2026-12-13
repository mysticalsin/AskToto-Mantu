#!/usr/bin/env node
/**
 * validate-metis-skills.mjs - Validates all Metis repo skills (7 locked mode/style skills in skills/
 * and 9 workflow skills in .specify/skills/) against Google's official Agent Skills standard and
 * the SHA-256 mode-skills lock.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildLock, diffLock, readLock } from './lock-mode-skills.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..')

const NEG_TRIGGER_RE = /(don't use|do not use|never use|not for|skip for|use .+ instead)/i
const REL_LINK_RE = /\[[^\]]+\]\(((?:references|scripts)\/[^)#\s]+)\)/g

function parseFrontmatter(raw) {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(raw)
  if (!m) return null
  const fields = {}
  for (const line of m[1].split('\n')) {
    const idx = line.indexOf(':')
    if (idx === -1 || /^\s/.test(line)) continue
    fields[line.slice(0, idx).trim()] = line
      .slice(idx + 1)
      .trim()
      .replace(/^["']|["']$/g, '')
  }
  return { fields, body: m[2] }
}

function validateFile(skillPath, expectedName, isLockedModeSkill) {
  const errors = []
  const raw = readFileSync(skillPath, 'utf8').replace(/\r\n/g, '\n')
  const lines = raw.split('\n').length
  const bytes = Buffer.byteLength(raw, 'utf8')
  if (lines > 500) errors.push(`${expectedName}: ${lines} lines exceeds 500`)
  if (bytes > 24576) errors.push(`${expectedName}: ${bytes} bytes exceeds 24576`)
  if (raw.includes('\u2014')) errors.push(`${expectedName}: contains em dash`)

  const parsed = parseFrontmatter(raw)
  if (!parsed) {
    errors.push(`${expectedName}: missing YAML frontmatter`)
    return errors
  }
  const { fields, body } = parsed
  if (expectedName === 'caveman') {
    // caveman-ask.contract.test.ts enforces strict Metis YAML (id/version/locked only, no name/description in frontmatter).
    if (fields.id !== 'caveman') errors.push(`${expectedName}: id '${fields.id}' != 'caveman'`)
    if (fields.name || fields.description) {
      errors.push(`${expectedName}: must not declare name/description in YAML frontmatter (caveman-ask contract)`)
    }
    if (!NEG_TRIGGER_RE.test(body)) {
      errors.push(`${expectedName}: body missing negative trigger`)
    }
  } else {
    if (fields.name !== expectedName) errors.push(`${expectedName}: name '${fields.name}' != '${expectedName}'`)
    if (!fields.description) {
      errors.push(`${expectedName}: missing description`)
    } else {
      if (fields.description.length > 350) {
        errors.push(`${expectedName}: description too long (${fields.description.length} > 350)`)
      }
      if (!NEG_TRIGGER_RE.test(fields.description)) {
        errors.push(`${expectedName}: description missing negative trigger`)
      }
    }
  }
  if (isLockedModeSkill && fields.locked !== 'true') {
    errors.push(`${expectedName}: locked mode skill must set locked: true`)
  }
  if (!/^##\s+When to use this skill\b/im.test(body)) {
    errors.push(`${expectedName}: missing '## When to use this skill'`)
  }
  if (!/^##\s+How to use it\b/im.test(body)) {
    errors.push(`${expectedName}: missing '## How to use it'`)
  }

  const dir = dirname(skillPath)
  for (const match of body.matchAll(REL_LINK_RE)) {
    const target = join(dir, match[1])
    if (!existsSync(target) || statSync(target).size === 0) {
      errors.push(`${expectedName}: broken or empty link '${match[1]}'`)
    }
  }
  return errors
}

function main(argv = process.argv.slice(2)) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log('Usage: node scripts/validate-metis-skills.mjs [--help]')
    console.log(
      'Validates all 7 shipped skills/ and 9 .specify/skills/ against Google Agent Skills rules and mode-skills.lock.json.'
    )
    return 0
  }

  const errors = []
  const lockDiff = diffLock(buildLock(), readLock())
  for (const e of lockDiff) errors.push(`mode-skills.lock.json: ${e}`)

  const modeFiles = [
    ['humanizer', join(REPO_ROOT, 'skills', 'humanizer', 'SKILL.md')],
    ['caveman', join(REPO_ROOT, 'skills', 'caveman', 'SKILL.md')],
    ...['general', 'meeting', 'sales', 'cold-call', 'interview'].map((id) => [
      id,
      join(REPO_ROOT, 'skills', 'modes', id, 'SKILL.md')
    ])
  ]
  for (const [id, file] of modeFiles) {
    errors.push(...validateFile(file, id, true))
  }

  const speckitRoot = join(REPO_ROOT, '.specify', 'skills')
  const speckitDirs = existsSync(speckitRoot)
    ? readdirSync(speckitRoot)
        .filter((d) => !d.startsWith('.') && existsSync(join(speckitRoot, d, 'SKILL.md')))
        .sort()
    : []
  for (const dir of speckitDirs) {
    errors.push(...validateFile(join(speckitRoot, dir, 'SKILL.md'), dir, false))
  }

  const total = modeFiles.length + speckitDirs.length
  if (errors.length) {
    console.error(`Metis skills validation FAILED (${errors.length} issue(s) across ${total} skills):`)
    for (const e of errors) console.error(`  - ${e}`)
    return 1
  }
  console.log(
    `Metis skills validation PASS: ${total}/${total} skills (${modeFiles.length} locked + ${speckitDirs.length} speckit) + SHA-256 lock OK`
  )
  return 0
}

process.exit(main())
