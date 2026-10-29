/**
 * Pure helpers and record plumbing for the Windows acceptance workflow (.github/workflows/windows-acceptance.yml).
 *
 * Every check writes ONE content-free JSON record to <report dir>/checks/<id>.json; `assembleReport` joins them with
 * the runner facts into windows-acceptance.json. A record carries a status (PASS, FAIL or BLOCKED), a one-line
 * summary, optional named parts and a small evidence object of codes, counts and booleans. It never carries a
 * transcript, a screenshot, a path outside the synthetic fixtures, a secret, or a user name other than the
 * synthetic ones: `scrubValue` removes every forbidden literal (the in-run password, the runner's own user name)
 * before a record is written.
 *
 * Importing this module starts no process.
 */
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const REPORT_SCHEMA = 'metis.windows-acceptance.v1'

export const STATUS = Object.freeze({
  PASS: 'PASS',
  FAIL: 'FAIL',
  BLOCKED: 'BLOCKED'
})

/** The eight checks of the owner's Windows checklist (CAP-30), in run order. */
export const CHECKS = Object.freeze([
  {
    id: 'build-install',
    title: 'Unsigned build installs from the NSIS Setup and passes the packaged smoke'
  },
  {
    id: 'hostile-profile',
    title: 'Standard user whose name has a space and "&" installs and runs the app'
  },
  {
    id: 'dpapi-cross-user',
    title: 'Encrypted key files copied to another Windows user cannot be decrypted'
  },
  {
    id: 'long-paths',
    title: 'App starts and quits with LongPathsEnabled=0 and =1 on a >260 character userData path'
  },
  {
    id: 'defender',
    title: 'Defender real-time protection on: install, scan and launch still pass'
  },
  {
    id: 'orphan-processes',
    title: 'No node.exe/cmd.exe/Metis descendants survive a quit or a hard kill'
  },
  {
    id: 'writable-server-folder',
    title: 'A user-writable stdio server folder is refused'
  },
  {
    id: 'tls-inspection',
    title: 'A TLS-inspecting proxy with its root CA in the machine store'
  }
])
export const CHECK_IDS = Object.freeze(CHECKS.map((check) => check.id))

/** What a hosted windows-latest VM cannot prove. Listed in every report so a PASS is never over-read. */
export const NOT_COVERED = Object.freeze([
  'entra-joined-device: the hosted VM is a workgroup machine, not Entra-joined or domain-joined',
  'signed-nsis: the build is unsigned (no signing secret reaches this workflow)',
  'windows-11-client-sku: the hosted image is Windows Server, not a Windows 11 client',
  'onedrive-redirected-profile: no real OneDrive sync client or Files On-Demand on the hosted VM; only a SIMULATED Documents redirection runs (hostile-profile/onedrive-redirect-simulated)',
  'corporate-edr: only Microsoft Defender runs, not a third-party EDR agent',
  'custom-mcp-stdio-in-packaged-app: the stdio path is exercised through the production modules on the VM (orphan-processes/stdio-*), not inside Metis.exe, because enabling a server needs a signed-in Entra owner session and the owner confirm card'
])

/** The Windows 11 leg (windows-11-arm) runs the x64 Setup from the server leg under x64 emulation. */
export const LEG = Object.freeze({
  SERVER_X64: 'server-x64',
  WIN11_ARM64: 'win11-arm64'
})

export function legFromEnv(env) {
  return env.ACC_LEG === LEG.WIN11_ARM64 ? LEG.WIN11_ARM64 : LEG.SERVER_X64
}

/** True iff the facts prove a Windows 11 client SKU (ProductType 1 and a "Windows 11" caption). */
/** @param {any} [facts] */
export function isWindows11Client(facts) {
  return facts?.productType === 1 && /windows 11/i.test(String(facts?.osCaption ?? ''))
}

/**
 * What the given leg cannot prove. The client SKU is dropped only when the OS facts measured on the runner prove it
 * (caption and ProductType); the win11 leg is not a native arm64 build.
 */
/** @param {string} leg @param {any} [facts] */
export function notCoveredFor(leg, facts = undefined) {
  if (leg !== LEG.WIN11_ARM64) return NOT_COVERED
  return Object.freeze([
    ...NOT_COVERED.filter((item) => !(item.startsWith('windows-11-client-sku:') && isWindows11Client(facts))),
    'native-arm64-build: the app under test is the x64 Setup built on the server leg, run under Windows 11 ARM64 x64 emulation'
  ])
}

/** What this runner measured as covered, with its evidence (never a claim without the OS facts behind it). */
/** @param {any} [facts] */
export function coveredFor(facts) {
  if (!isWindows11Client(facts)) return []
  return [
    {
      id: 'windows-11-client-sku',
      status: STATUS.PASS,
      summary: 'the runner is a Windows 11 client SKU (Win32_OperatingSystem ProductType 1, caption names Windows 11)',
      evidence: { osCaption: facts.osCaption, productType: facts.productType, windowsBuild: facts.windowsBuild }
    }
  ]
}

/** The installer-sha256 part of build-install. `origin` is 'job1-artifact' when the Setup was downloaded, not built. */
export function installerShaPart(sha, origin) {
  if (!/^[0-9a-f]{64}$/.test(sha ?? '')) {
    return {
      id: 'installer-sha256',
      status: STATUS.FAIL,
      summary: 'no installer sha256 was recorded'
    }
  }
  return {
    id: 'installer-sha256',
    status: STATUS.PASS,
    summary:
      origin === 'job1-artifact'
        ? 'Setup downloaded from the x64 job artifact and its sha256 verified against SHA256SUMS'
        : 'Setup built unsigned and its sha256 is recorded'
  }
}

const STATUS_RANK = Object.freeze({ PASS: 0, BLOCKED: 1, FAIL: 2 })

/** Worst of several statuses: FAIL beats BLOCKED beats PASS. An empty list is BLOCKED (nothing was proven). */
export function worstStatus(statuses) {
  if (!Array.isArray(statuses) || statuses.length === 0) return STATUS.BLOCKED
  let worst = STATUS.PASS
  for (const status of statuses) {
    if (!(status in STATUS_RANK)) return STATUS.FAIL
    if (STATUS_RANK[status] > STATUS_RANK[worst]) worst = status
  }
  return worst
}

/** Literals that must never reach a record: the in-run password and the runner account's own names. */
export function defaultForbidden(env = process.env) {
  const values = [env.ACC_PW, env.USERNAME, env.USER, env.USERPROFILE, env.HOME]
  return values.filter((value) => typeof value === 'string' && value.length >= 4)
}

export function scrubString(text, forbidden) {
  let out = text
  for (const literal of forbidden) {
    if (literal) out = out.split(literal).join('<redacted>')
  }
  return out
}

/** Deep copy with every forbidden literal replaced in every string (keys included). */
export function scrubValue(value, forbidden) {
  if (typeof value === 'string') return scrubString(value, forbidden)
  if (Array.isArray(value)) return value.map((item) => scrubValue(item, forbidden))
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [scrubString(key, forbidden), scrubValue(item, forbidden)])
    )
  }
  return value
}

const MAX_SUMMARY = 400

function oneLine(text) {
  const flat = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  return flat.length > MAX_SUMMARY ? `${flat.slice(0, MAX_SUMMARY - 1)}…` : flat
}

/**
 * Build a validated record. With `parts` and no explicit status the record takes the worst part status.
 * @param {{ id: string, status?: string, summary: string, parts?: {id: string, status: string, summary: string}[],
 *   evidence?: Record<string, unknown>, durationMs?: number, forbidden?: string[] }} input
 */
export function makeRecord(input) {
  const { id, summary, parts = [], evidence = {}, durationMs = null } = input
  if (!CHECK_IDS.includes(id)) throw new Error(`makeRecord: unknown check id ${String(id)}`)
  const cleanParts = parts.map((part) => {
    if (!(part.status in STATUS)) throw new Error(`makeRecord: bad part status for ${part.id}`)
    return {
      id: String(part.id),
      status: part.status,
      summary: oneLine(part.summary)
    }
  })
  const status = input.status ?? worstStatus(cleanParts.map((part) => part.status))
  if (!(status in STATUS)) throw new Error(`makeRecord: bad status ${String(status)}`)
  const record = {
    id,
    status,
    summary: oneLine(summary),
    parts: cleanParts,
    evidence,
    durationMs: typeof durationMs === 'number' ? Math.round(durationMs) : null
  }
  return scrubValue(record, input.forbidden ?? defaultForbidden())
}

export function recordPath(dir, id) {
  return join(dir, 'checks', `${id}.json`)
}

export function writeRecord(dir, record) {
  mkdirSync(join(dir, 'checks'), { recursive: true })
  writeFileSync(recordPath(dir, record.id), `${JSON.stringify(record, null, 2)}\n`)
}

/** An exception's class name and Node/Win32 code only: messages can carry paths and user names. */
export function errorCode(error) {
  if (!error || typeof error !== 'object') return 'unknown'
  const code = typeof error.code === 'string' || typeof error.code === 'number' ? String(error.code) : null
  const name = typeof error.name === 'string' ? error.name : 'Error'
  return code ? `${name}:${code}` : name
}

/**
 * Run one check body and always leave a record behind. The body returns the makeRecord input (without `id` and
 * `durationMs`); a thrown error becomes a FAIL record that names only the error class and code.
 */
export async function runCheck(id, dir, body) {
  const started = Date.now()
  let record
  try {
    const result = await body()
    record = makeRecord({ ...result, id, durationMs: Date.now() - started })
  } catch (error) {
    record = makeRecord({
      id,
      status: STATUS.FAIL,
      summary: `the check crashed before it could finish (${errorCode(error)})`,
      evidence: { crash: errorCode(error) },
      durationMs: Date.now() - started
    })
  }
  writeRecord(dir, record)
  console.log(`[windows-acceptance] ${id}: ${record.status} - ${record.summary}`)
  return record
}

/** In-run password: complexity-safe (upper, lower, digit, symbol) and never printed by this module. */
export function generatePassword(random = randomBytes) {
  return `Aa1!${random(18).toString('hex')}`
}

/** Runner image and OS facts. `osRelease` is os.release() ("10.0.26100"), `osVersion` os.version(). */
/** @param {{ env: any, osRelease?: any, osVersion?: any, osArch?: any, nodeVersion?: any, osCaption?: any, productType?: any }} input */
export function runnerFacts({ env, osRelease, osVersion, osArch, nodeVersion, osCaption, productType }) {
  const leg = legFromEnv(env)
  return {
    leg,
    appUnderTest: leg === LEG.WIN11_ARM64 ? { arch: 'x64', emulated: true } : { arch: osArch ?? null, emulated: false },
    runnerImageOs: env.ImageOS ?? null,
    runnerImageVersion: env.ImageVersion ?? null,
    osCaption: osCaption ?? null,
    productType: Number.isInteger(productType) ? productType : null,
    windowsBuild: osRelease ?? null,
    windowsEdition: osVersion ?? null,
    arch: osArch ?? null,
    node: nodeVersion ?? null,
    githubRunId: env.GITHUB_RUN_ID ?? null,
    commit: env.GITHUB_SHA ?? null
  }
}

/** Join the per-check records into the uploaded report. A missing record is a FAIL, never a silent pass. */
export function assembleReport({ records, facts, installerSha256 }) {
  const byId = new Map(records.map((record) => [record.id, record]))
  const checks = CHECKS.map((check) => {
    const record = byId.get(check.id)
    if (record) return { ...record, title: check.title }
    return {
      id: check.id,
      title: check.title,
      status: STATUS.FAIL,
      summary: 'no record: the check did not run or its step was skipped after an earlier failure',
      parts: [],
      evidence: {},
      durationMs: null
    }
  })
  const totals = { PASS: 0, FAIL: 0, BLOCKED: 0 }
  for (const check of checks) totals[check.status] += 1
  return {
    schema: REPORT_SCHEMA,
    overall: worstStatus(checks.map((check) => check.status)),
    totals,
    runner: facts,
    installerSha256: installerSha256 ?? null,
    checks,
    covered: coveredFor(facts),
    notCovered: notCoveredFor(facts.leg, facts)
  }
}

/** Markdown for the job summary: one row per check, then the parts that are not a plain pass. */
export function summaryMarkdown(report) {
  const lines = [
    '### Windows acceptance (2.12)',
    '',
    `Overall: **${report.overall}** (PASS ${report.totals.PASS}, FAIL ${report.totals.FAIL}, BLOCKED ${report.totals.BLOCKED})`,
    '',
    '| Check | Status | Evidence summary |',
    '|---|---|---|'
  ]
  for (const check of report.checks)
    lines.push(`| ${check.id} | ${check.status} | ${check.summary.replace(/\|/g, '/')} |`)
  const open = report.checks.flatMap((check) =>
    check.parts
      .filter((part) => part.status !== STATUS.PASS)
      .map((part) => `- ${check.id}/${part.id}: ${part.status} - ${part.summary}`)
  )
  if (open.length > 0) lines.push('', 'Parts that are not a pass:', ...open)
  if (report.covered?.length)
    lines.push('', 'Covered on this runner:', ...report.covered.map((item) => `- ${item.id}: ${item.summary}`))
  lines.push('', 'Not covered by a hosted VM:', ...report.notCovered.map((item) => `- ${item}`))
  return `${lines.join('\n')}\n`
}

/** The job fails only on a FAIL. BLOCKED is reported, never hidden, but is not a defect in the build. */
export function gateExitCode(report) {
  return report.overall === STATUS.FAIL ? 1 : 0
}

export function readRecords(dir, ids = CHECK_IDS) {
  const records = []
  for (const id of ids) {
    try {
      const parsed = JSON.parse(readFileSync(recordPath(dir, id), 'utf8'))
      if (parsed && parsed.id === id && parsed.status in STATUS) records.push(parsed)
    } catch {
      /* a missing or malformed record is reported as FAIL by assembleReport */
    }
  }
  return records
}

/** Win32 logon/launch errors that mean "this runner cannot start a process as another user", not "the app broke". */
export const LAUNCH_BLOCKING_CODES = Object.freeze([5, 1326, 1327, 1328, 1329, 1385, 1909, 1331])

export function isLaunchBlocking(win32Code) {
  return LAUNCH_BLOCKING_CODES.includes(win32Code)
}
