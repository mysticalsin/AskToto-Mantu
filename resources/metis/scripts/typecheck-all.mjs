#!/usr/bin/env node
/**
 * Concurrent TypeScript typecheck runner across all 7 repository projects.
 *
 * Runs every tsconfig project and any `--with <script>` gates (such as
 * `scripts/check-test-types.mjs`) in parallel while buffering per-project
 * output so diagnostics never interleave.
 */
import { spawn } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tscBin = join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc')

const TSC_PROJECTS = [
  'tsconfig.node.json',
  'tsconfig.web.json',
  'operator/tsconfig.json',
  'operator/client/tsconfig.json',
  'meeting-bot/tsconfig.json',
  'teams-presence/tsconfig.json'
]

function parseWithScripts(argv) {
  const scripts = []
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--with') {
      const next = argv[i + 1]
      if (!next) {
        throw new Error('--with requires a script path argument')
      }
      scripts.push(next)
      i += 1
    } else if (arg.startsWith('--with=')) {
      const value = arg.slice('--with='.length)
      if (!value) {
        throw new Error('--with= requires a non-empty script path')
      }
      scripts.push(value)
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  if (scripts.length === 0) {
    scripts.push('scripts/check-test-types.mjs')
  }
  return [...new Set(scripts)]
}

function runJob(label, args) {
  return new Promise((resolveJob) => {
    const startedAt = Date.now()
    const stdoutChunks = []
    const stderrChunks = []
    const child = spawn(process.execPath, args, {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    })

    child.stdout.on('data', (chunk) => stdoutChunks.push(chunk))
    child.stderr.on('data', (chunk) => stderrChunks.push(chunk))

    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      resolveJob({
        label,
        durationMs: Date.now() - startedAt,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        ...result
      })
    }

    child.on('error', (error) => {
      finish({ ok: false, code: null, signal: null, error: error.message })
    })

    child.on('close', (code, signal) => {
      finish({ ok: code === 0 && signal == null, code, signal, error: null })
    })
  })
}

async function main() {
  const t0 = Date.now()
  const withScripts = parseWithScripts(process.argv.slice(2))

  const jobs = [
    ...TSC_PROJECTS.map((project) =>
      runJob(project, [tscBin, '--noEmit', '-p', join(repoRoot, project)])
    ),
    ...withScripts.map((scriptPath) =>
      runJob(scriptPath, [resolve(repoRoot, scriptPath)])
    )
  ]

  const results = await Promise.all(jobs)
  const failed = results.filter((r) => !r.ok)

  for (const r of results) {
    if (r.ok) {
      const out = r.stdout.trim()
      if (out) console.log(out)
    }
  }

  if (failed.length > 0) {
    for (const r of failed) {
      const reason = r.error
        ? `spawn error: ${r.error}`
        : r.signal
          ? `signal ${r.signal}`
          : `exit ${r.code}`
      console.error(`\n[typecheck] FAIL: ${r.label} (${reason}, ${r.durationMs} ms)`)
      const combined = `${r.stdout}${r.stderr}`.trim()
      if (combined) console.error(combined)
    }
    console.error(
      `\n[typecheck] FAIL: ${failed.length}/${results.length} projects failed in ${Date.now() - t0} ms.`
    )
    process.exit(1)
  }

  console.log(`[typecheck] OK: ${results.length} projects checked in ${Date.now() - t0} ms.`)
}

main().catch((error) => {
  console.error(`[typecheck] FAIL: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
