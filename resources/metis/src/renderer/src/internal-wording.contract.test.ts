import { createElement } from 'react'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { PROVIDERS } from '@shared/providers'
import {
  quickActionUnavailableMessage,
  dustAgentUnavailableMessage,
  spotlightRefUnavailableMessage
} from '@shared/quick-actions'
import { buildResponsivenessReport, emptySnapshot } from '@shared/responsiveness-metrics'
import { ResponsivenessRows } from './features/settings/ResponsivenessPanel'

/**
 * P4 (internal wording): text the user reads carries no build or gate codes, ticket ids, platform triplets,
 * function or environment-variable names, or developer phrasing. Comments are not copy, so the scan walks the
 * TypeScript syntax tree and looks only at string literals, template parts and JSX text. Tests, the audio
 * worklet sources (JavaScript shipped as a string) and fixtures are excluded.
 *
 * Add a pattern here when a new kind of internal wording shows up; do not add an exception list. Technical
 * detail the user opens on purpose (the About diagnostics) is held to the same patterns: it is written in plain
 * words and lives behind a Details disclosure.
 */
const PATTERNS: Array<[string, RegExp]> = [
  ['build or gate code', /\bG\d{2}\b/],
  ['ticket id', /\b(?:MQA|M2)-\d+\b/],
  ['status label from the program tracker', /\bPROPOSED\b/],
  ['platform triplet', /\b(?:darwin|win32|linux)[ -](?:arm64|x64|ia32|x86_64)\b/i],
  ['function name', /\b[a-z]+[A-Z][A-Za-z0-9]*\(\)/],
  [
    'environment variable',
    /\b(?:METIS|ASKTOTO|OPENAI|ANTHROPIC|SONIOX|DEEPGRAM|CLOUDFLARE|DUST|ELEVENLABS)_[A-Z0-9_]+\b|\b[A-Z][A-Z0-9]+_(?:API_KEY|TOKEN|SECRET)\b/
  ],
  [
    'developer phrasing',
    /workspace-mismatch|dead-end|\bpayload\b|prerelease|QA-approved|\b(?:hard|soft) (?:calendar|organizational) gate\b|caveman|operator skill/i
  ]
]

function findings(text: string): string[] {
  return PATTERNS.filter(([, re]) => re.test(text)).map(([name]) => name)
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      return entry.name === 'node_modules' || entry.name === 'test-helpers' || entry.name === '__fixtures__'
        ? []
        : sourceFiles(path)
    }
    if (!/\.tsx?$/.test(entry.name)) return []
    if (/\.test\.tsx?$|\.d\.ts$|worklet-src\.ts$/.test(entry.name)) return []
    return [path]
  })
}

/** Every string a file can put on screen: literals, template parts and JSX text, never comments or imports. */
function visibleStrings(path: string): Array<{ line: number; text: string }> {
  const source = readFileSync(path, 'utf8')
  const file = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  )
  const out: Array<{ line: number; text: string }> = []
  const visit = (node: ts.Node): void => {
    const isText =
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isJsxText(node)
    if (isText && !ts.isImportDeclaration(node.parent) && !ts.isExportDeclaration(node.parent)) {
      const text = (node as ts.StringLiteral).text
      if (text.trim())
        out.push({ line: file.getLineAndCharacterOfPosition(node.getStart()).line + 1, text: text.trim() })
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return out
}

describe('no internal wording in user-visible strings', () => {
  it('finds nothing in any renderer source string, template part or JSX text', () => {
    const root = __dirname
    const hits = sourceFiles(root).flatMap((path) =>
      visibleStrings(path).flatMap(({ line, text }) =>
        findings(text).map((name) => `${path.slice(root.length + 1)}:${line} [${name}] ${text.slice(0, 90)}`)
      )
    )
    expect(hits, hits.join('\n')).toEqual([])
  })
})

describe('no internal wording in strings that reach the screen from shared maps', () => {
  it('provider key hints are plain', () => {
    const bad = Object.entries(PROVIDERS).flatMap(([id, def]) =>
      findings(String(def.keyHint ?? '')).map((name) => `${id}: ${def.keyHint} [${name}]`)
    )
    expect(bad, bad.join('\n')).toEqual([])
  })

  it('setup and unavailable messages are plain sentences', () => {
    const messages = [
      spotlightRefUnavailableMessage(),
      dustAgentUnavailableMessage(),
      dustAgentUnavailableMessage(true),
      quickActionUnavailableMessage('summarize'),
      quickActionUnavailableMessage('factcheck'),
      quickActionUnavailableMessage('whatnext')
    ]
    for (const message of messages) {
      expect(findings(message), message).toEqual([])
      expect(message, message).not.toMatch(/\bCLI\b/)
    }
  })

  it('the responsiveness report in About reads in words, behind a Details disclosure', () => {
    const report = buildResponsivenessReport(emptySnapshot(), {
      identity: { platform: 'darwin', arch: 'arm64', appVersion: '0.0.0-test' },
      generatedAt: new Date('2026-10-22T00:00:00.000Z')
    })
    const html = renderToStaticMarkup(createElement(ResponsivenessRows, { report }))
    const text = html.replace(/<[^>]+>/g, ' ')
    expect(findings(text), text).toEqual([])
    expect(html).toContain('<details')
    expect(html).toContain('<summary')
  })
})
