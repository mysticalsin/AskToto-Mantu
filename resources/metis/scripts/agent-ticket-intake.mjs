#!/usr/bin/env node
/**
 * Centralized Métis Ticket -> Agent Task Intake Bridge.
 *
 * Reads open GitHub Issues labeled `agent-ready` (or `metis-factory`) from the centralized
 * repository (`mysticalsin/AskToto-Mantu` by default, override via METIS_TICKETS_REPO) and
 * emits structured `metis.agent.task.v1` JSON + Markdown briefs into `_relay/agent-tasks/`
 * so autonomous coding agents (Claude / Codex / Antigravity) can pick them up, reproduce with
 * fail-first tests, verify on Mac & Windows CI, and open a Draft PR referencing `Fixes #<id>`.
 *
 * Usage:
 *   node scripts/agent-ticket-intake.mjs [--repo mysticalsin/AskToto-Mantu] [--label agent-ready] [--out <dir>]
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))

function parseArg(flag, fallback) {
  const idx = process.argv.indexOf(flag)
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback
}

const REPO = parseArg('--repo', process.env.METIS_TICKETS_REPO || 'mysticalsin/AskToto-Mantu')
const LABEL = parseArg('--label', 'agent-ready')
const OUT_DIR = resolve(parseArg('--out', join(__dirname, '..', '..', '..', '_relay', 'agent-tasks')))

export function toAgentTaskManifest(issue, repo = REPO) {
  const labels = (issue.labels || []).map((l) => (typeof l === 'string' ? l : l.name)).filter(Boolean)
  const isBug = labels.includes('bug') || String(issue.title || '').toLowerCase().includes('[bug]')
  return {
    schema: 'metis.agent.task.v1',
    source: 'github-issues',
    repo,
    issueNumber: issue.number,
    ticketId: `GH-${issue.number}`,
    url: issue.url,
    mode: isBug ? 'fix-bug' : 'build-feature',
    targetTag: 'metis-factory',
    labels,
    summary: String(issue.title || '').trim(),
    description: String(issue.body || '').trim(),
    createdAt: issue.createdAt || new Date().toISOString(),
    acceptanceChecklist: [
      'Reproduce with a fail-first unit or E2E test',
      'Implement fix preserving G19 isolation, D3 confidentiality, and Mac/Windows parity',
      'Pass Rust cargo test + Vitest + 7-project typecheck + Mac & Windows E2E CI',
      `Open Draft PR referencing "Fixes #${issue.number}"`
    ]
  }
}

export function renderAgentBriefMarkdown(task) {
  return [
    `# Agent Task: ${task.ticketId} (${task.mode})`,
    '',
    `- **Source Issue:** ${task.url}`,
    `- **Repository:** ${task.repo}`,
    `- **Labels:** ${task.labels.join(', ') || 'none'}`,
    `- **Created:** ${task.createdAt}`,
    '',
    '## Summary',
    '',
    task.summary,
    '',
    '## Ticket Body',
    '',
    task.description || '(empty)',
    '',
    '## Required Verification',
    '',
    ...task.acceptanceChecklist.map((item) => `- [ ] ${item}`),
    ''
  ].join('\n')
}

function main() {
  const raw = execFileSync(
    'gh',
    ['issue', 'list', '-R', REPO, '--label', LABEL, '--state', 'open', '--json', 'number,title,body,labels,url,createdAt', '--limit', '50'],
    { encoding: 'utf8' }
  )
  const issues = JSON.parse(raw || '[]')
  mkdirSync(OUT_DIR, { recursive: true })
  const written = []
  for (const issue of issues) {
    const task = toAgentTaskManifest(issue, REPO)
    const jsonPath = join(OUT_DIR, `${task.ticketId}.task.json`)
    const mdPath = join(OUT_DIR, `${task.ticketId}.task.md`)
    writeFileSync(jsonPath, JSON.stringify(task, null, 2) + '\n', 'utf8')
    writeFileSync(mdPath, renderAgentBriefMarkdown(task), 'utf8')
    written.push({ ticketId: task.ticketId, jsonPath, mdPath })
  }
  console.log(JSON.stringify({ ok: true, repo: REPO, label: LABEL, count: written.length, tasks: written }))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
