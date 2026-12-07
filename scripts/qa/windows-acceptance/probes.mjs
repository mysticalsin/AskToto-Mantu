/**
 * Pure classifiers and expression builders for the Windows acceptance checks. Nothing here touches the machine, so
 * each is unit-tested on any host (probes.test.ts). The impure runners live in checks.mjs.
 */
import path from 'node:path'
import { STATUS } from './lib.mjs'

/* ---------------------------------------------------------------------------------------------------------- */
/* Defender                                                                                                    */
/* ---------------------------------------------------------------------------------------------------------- */

/** PowerShell that prints Defender state as one JSON line: booleans, versions and exclusion lists only. */
export const DEFENDER_STATUS_SCRIPT = [
  "$ErrorActionPreference = 'Stop';",
  'try {',
  '  $s = Get-MpComputerStatus; $p = Get-MpPreference;',
  '  [ordered]@{ available = $true; realTime = [bool]$s.RealTimeProtectionEnabled; antivirus = [bool]$s.AntivirusEnabled;',
  '    service = [bool]$s.AMServiceEnabled; tamper = [bool]$s.IsTamperProtected; engine = [string]$s.AMEngineVersion;',
  '    signatures = [string]$s.AntivirusSignatureVersion; exclusionPaths = @($p.ExclusionPath | Where-Object { $_ });',
  '    exclusionProcesses = @($p.ExclusionProcess | Where-Object { $_ }) } | ConvertTo-Json -Compress',
  '} catch { [ordered]@{ available = $false; error = $_.Exception.GetType().Name } | ConvertTo-Json -Compress }'
].join(' ')

/** Parse the one JSON line DEFENDER_STATUS_SCRIPT prints; anything else is an unavailable Defender. */
export function parseDefenderStatus(text) {
  const line = String(text ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('{'))
    .pop()
  if (!line) return { available: false, error: 'NoOutput' }
  try {
    const parsed = JSON.parse(line)
    if (parsed.available !== true) return { available: false, error: String(parsed.error ?? 'Unavailable') }
    return {
      available: true,
      realTime: parsed.realTime === true,
      antivirus: parsed.antivirus === true,
      service: parsed.service === true,
      tamper: parsed.tamper === true,
      engine: String(parsed.engine ?? ''),
      signatures: String(parsed.signatures ?? ''),
      exclusionPaths: [parsed.exclusionPaths ?? []].flat().map(String),
      exclusionProcesses: [parsed.exclusionProcesses ?? []].flat().map(String)
    }
  } catch {
    return { available: false, error: 'BadOutput' }
  }
}

/** Exclusion entries that cover (are an ancestor of, or equal to) any of the target paths. */
export function exclusionsCovering(exclusionPaths, targets) {
  const norm = (p) =>
    path.win32
      .normalize(p)
      .replace(/[\\/]+$/, '')
      .toLowerCase()
  return exclusionPaths.filter((exclusion) => {
    if (/[*?]/.test(exclusion)) return false
    const root = norm(exclusion)
    return targets.some((target) => {
      const t = norm(target)
      return t === root || t.startsWith(`${root}\\`)
    })
  })
}

/**
 * Verdict parts for the Defender check. `after` is the status re-read once an enable was attempted; `covering` the
 * exclusions still covering the test paths; `install` / `scan` / `launch` are the observed outcomes.
 */
export function defenderParts({ after, covering, installExit, threats, launch }) {
  const parts = []
  if (!after.available) {
    parts.push({
      id: 'realtime-protection',
      status: STATUS.BLOCKED,
      summary: `Defender cmdlets unavailable on this runner (${after.error}); real-time protection cannot be read`
    })
  } else if (after.realTime && after.antivirus && after.service) {
    parts.push({
      id: 'realtime-protection',
      status: STATUS.PASS,
      summary: 'RealTimeProtectionEnabled is true'
    })
  } else {
    parts.push({
      id: 'realtime-protection',
      status: STATUS.BLOCKED,
      summary: `real-time protection is off on this runner and could not be enabled (tamper protected: ${after.tamper})`
    })
  }
  parts.push(
    covering.length === 0
      ? {
          id: 'no-exclusion-cover',
          status: STATUS.PASS,
          summary: 'no Defender exclusion covers the install, temp or workspace paths'
        }
      : {
          id: 'no-exclusion-cover',
          status: STATUS.BLOCKED,
          summary: `${covering.length} Defender exclusion(s) still cover the test paths, so the scan is not a real one`
        }
  )
  parts.push(
    installExit === 0
      ? {
          id: 'install-under-defender',
          status: STATUS.PASS,
          summary: 'Setup /S exited 0 with Defender active'
        }
      : {
          id: 'install-under-defender',
          status: STATUS.FAIL,
          summary: `Setup /S exited ${String(installExit)}`
        }
  )
  parts.push(
    threats === 0
      ? {
          id: 'scan-clean',
          status: STATUS.PASS,
          summary: 'custom scan of the install directory found 0 threats'
        }
      : {
          id: 'scan-clean',
          status: STATUS.FAIL,
          summary: `custom scan reported ${String(threats)} threat detection(s)`
        }
  )
  parts.push(
    launch.result === 'pass'
      ? {
          id: 'launch-under-defender',
          status: STATUS.PASS,
          summary: 'launch, quit and census passed with Defender active'
        }
      : launch.result === 'blocked'
        ? {
            id: 'launch-under-defender',
            status: STATUS.BLOCKED,
            summary: 'the runner could not perform the launch'
          }
        : {
            id: 'launch-under-defender',
            status: STATUS.FAIL,
            summary: `launch failed: ${launch.failures.join(',')}`
          }
  )
  return parts
}

/* ---------------------------------------------------------------------------------------------------------- */
/* Custom MCP stdio seam                                                                                       */
/* ---------------------------------------------------------------------------------------------------------- */

/**
 * Parts for the writable-server-folder check from the observations the live probe wrote
 * (live/stdio-writable-folder.live.ts: the PRODUCTION stdio launcher with the PRODUCTION Windows ACL probe, run on real
 * folders). Closed words only. A refusal only counts once the admin-only control was admitted: the ACL probe fails
 * closed, so on a machine where it cannot run, every path is "refused" and a refusal proves nothing.
 *
 * @param {null | { control?: any, writableFolder?: any, writableFile?: any }} obs
 */
export function writableFolderParts(obs) {
  const STATUS_ = { PASS: 'PASS', FAIL: 'FAIL', BLOCKED: 'BLOCKED' }
  if (!obs || typeof obs !== 'object') {
    return [
      {
        id: 'live-probe',
        status: STATUS_.FAIL,
        summary: 'the live probe wrote no observations (vitest did not run it to the end)'
      }
    ]
  }
  const control = obs.control ?? {}
  const controlAdmitted = control.setup === 'ok' && control.verify === 'ok' && control.prepare === 'resolved'
  const parts = [
    controlAdmitted
      ? {
          id: 'control-admin-only-admitted',
          status: STATUS_.PASS,
          summary:
            'a pinned executable in an admin-only folder passes the stdio launch gate (the ACL probe works on this machine)'
        }
      : {
          id: 'control-admin-only-admitted',
          status: STATUS_.BLOCKED,
          summary: `the admin-only baseline was not admitted (setup ${String(control.setup)}, verify ${String(control.verify)}, prepare ${String(control.prepare)}, ACL probe read ${String(control.aclRead)}): a refusal cannot be told from a failed probe`
        }
  ]
  for (const [id, label, key] of [
    ['refused-writable-folder', 'a folder a standard user can write to', 'writableFolder'],
    ['refused-writable-file', 'an executable a standard user can write to', 'writableFile']
  ]) {
    const o = obs[key] ?? {}
    if (!controlAdmitted) {
      parts.push({ id, status: STATUS_.BLOCKED, summary: `not judged: no admin-only control was admitted (${label})` })
    } else if (o.setup !== 'ok' || o.usersWriteAce !== true) {
      parts.push({
        id,
        status: STATUS_.BLOCKED,
        summary: `the fixture did not establish ${label} (setup ${String(o.setup)}, Users write ACE ${String(o.usersWriteAce)})`
      })
    } else if (o.verify === 'untrusted_acl' && o.prepare === 'untrusted_acl') {
      parts.push({
        id,
        status: STATUS_.PASS,
        summary: `${label} is refused at draft and again before every spawn (customMcp.stdioUntrustedAcl)`
      })
    } else if (o.verify === 'ok' || o.prepare === 'resolved') {
      parts.push({
        id,
        status: STATUS_.FAIL,
        summary: `${label} was ADMITTED by the stdio launch gate (verify ${String(o.verify)}, prepare ${String(o.prepare)})`
      })
    } else {
      parts.push({
        id,
        status: STATUS_.FAIL,
        summary: `${label} was refused for the wrong reason (verify ${String(o.verify)}, prepare ${String(o.prepare)})`
      })
    }
  }
  return parts
}

/** True iff any source text contains the honest TLS-inspection classification code. */
export function tlsInspectionCodePresent(sourceTexts) {
  return sourceTexts.some((text) => text.includes('tls_inspection'))
}

/* ---------------------------------------------------------------------------------------------------------- */
/* TLS inspection                                                                                              */
/* ---------------------------------------------------------------------------------------------------------- */

/**
 * An async expression evaluated in the app's MAIN process (through its loopback Node inspector). It returns codes
 * only: whether Node's own TLS stack and Chromium's network stack trust the interception proxy's CA, and the
 * control that Node reaches the host with no proxy at all. No certificate subject, header or body is returned.
 */
export function tlsProbeExpression({ proxyPort, host }) {
  const port = Number(proxyPort)
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('bad proxy port')
  if (!/^[a-z0-9.-]+$/i.test(host)) throw new Error('bad host')
  return `(async () => {
  const req = process.mainModule.require
  const tls = req('node:tls')
  const http = req('node:http')
  const electron = req('electron')
  const code = (e) => String((e && (e.code || e.name)) || 'error').slice(0, 64)
  ${APP_SEAM}
  const nodeDirect = await new Promise((resolve) => {
    const s = tls.connect({ host: ${JSON.stringify(host)}, port: 443, servername: ${JSON.stringify(host)} }, () => {
      resolve({ authorized: s.authorized === true, code: null })
      s.destroy()
    })
    s.on('error', (e) => resolve({ authorized: false, code: code(e) }))
    s.setTimeout(20000, () => { s.destroy(); resolve({ authorized: false, code: 'timeout' }) })
  })
  const nodeViaProxy = await new Promise((resolve) => {
    const creq = http.request({ host: '127.0.0.1', port: ${port}, method: 'CONNECT', path: ${JSON.stringify(`${host}:443`)} })
    creq.on('connect', (res, socket) => {
      const s = tls.connect({ socket, servername: ${JSON.stringify(host)} }, () => {
        resolve({ authorized: s.authorized === true, code: null })
        s.destroy()
      })
      s.on('error', (e) => resolve({ authorized: false, code: code(e) }))
    })
    creq.on('error', (e) => resolve({ authorized: false, code: 'proxy_' + code(e) }))
    creq.setTimeout(20000, () => { creq.destroy(); resolve({ authorized: false, code: 'timeout' }) })
    creq.end()
  })
  let chromiumViaProxy
  try {
    const ses = electron.session.fromPartition('acc-tls-probe')
    await ses.setProxy({ proxyRules: 'http://127.0.0.1:${port}' })
    const response = await ses.fetch(${JSON.stringify(`https://${host}/`)})
    chromiumViaProxy = { ok: true, status: response.status, code: null }
  } catch (e) {
    const match = /net::ERR_[A-Z_]+/.exec(String(e && e.message))
    chromiumViaProxy = { ok: false, status: null, code: match ? match[0] : code(e) }
  }
  const app = await appSeam(${port}, ${JSON.stringify(host)})
  return { nodeDirect, nodeViaProxy, chromiumViaProxy, app }
})()`
}

/** The QA-identity seam call, shared by both probe expressions: null when the build has no seam (a shipping build). */
const APP_SEAM = `const appSeam = async (port, host) => {
    const seam = globalThis.METIS_QA_TLS_PROBE
    if (typeof seam !== 'function') return null
    try { return await seam(port, host) } catch (e) { return { ok: false, status: null, code: 'seam_' + String((e && e.name) || 'error').slice(0, 32), classifiedTlsInspection: false } }
  }`

/**
 * After the CA has been removed from the machine store and the app relaunched: only what the app itself reports for
 * a real request through the interception proxy (the QA-identity seam), plus Chromium as the control that the
 * removal took effect. Codes and booleans only.
 */
export function tlsAppProbeExpression({ proxyPort, host }) {
  const port = Number(proxyPort)
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('bad proxy port')
  if (!/^[a-z0-9.-]+$/i.test(host)) throw new Error('bad host')
  return `(async () => {
  const electron = process.mainModule.require('electron')
  ${APP_SEAM}
  let chromiumViaProxy
  try {
    const ses = electron.session.fromPartition('acc-tls-probe-2')
    await ses.setProxy({ proxyRules: 'http://127.0.0.1:${port}' })
    const response = await ses.fetch(${JSON.stringify(`https://${host}/`)})
    chromiumViaProxy = { ok: true, status: response.status, code: null }
  } catch (e) {
    const match = /net::ERR_[A-Z_]+/.exec(String(e && e.message))
    chromiumViaProxy = { ok: false, status: null, code: match ? match[0] : String((e && (e.code || e.name)) || 'error').slice(0, 64) }
  }
  const app = await appSeam(${port}, ${JSON.stringify(host)})
  return { chromiumViaProxy, app }
})()`
}

/** Verdict parts for the TLS check from the observations. */
export function tlsParts({
  caInstalled,
  interceptionActive,
  probe,
  classificationCodePresent,
  caRemoved = false,
  probeWithoutCa = null
}) {
  const parts = []
  parts.push(
    caInstalled
      ? {
          id: 'ca-in-machine-store',
          status: STATUS.PASS,
          summary: 'proxy root CA is in the LocalMachine Root store'
        }
      : {
          id: 'ca-in-machine-store',
          status: STATUS.BLOCKED,
          summary: 'could not add the proxy root CA to the LocalMachine Root store'
        }
  )
  parts.push(
    interceptionActive
      ? {
          id: 'interception-active',
          status: STATUS.PASS,
          summary: 'a CONNECT through the proxy presents a mitmproxy-issued leaf'
        }
      : {
          id: 'interception-active',
          status: STATUS.BLOCKED,
          summary: 'the proxy did not intercept TLS, so trust cannot be judged'
        }
  )
  if (!probe) {
    parts.push({
      id: 'chromium-trusts-os-store',
      status: STATUS.BLOCKED,
      summary: 'no probe result: the app inspector was unavailable'
    })
    parts.push({
      id: 'node-trusts-os-store',
      status: STATUS.BLOCKED,
      summary: 'no probe result: the app inspector was unavailable'
    })
  } else {
    const { nodeDirect, nodeViaProxy, chromiumViaProxy } = probe
    parts.push(
      chromiumViaProxy.ok
        ? {
            id: 'chromium-trusts-os-store',
            status: STATUS.PASS,
            summary: `Chromium network stack accepted the intercepted chain (HTTP ${chromiumViaProxy.status})`
          }
        : {
            id: 'chromium-trusts-os-store',
            status: interceptionActive && caInstalled ? STATUS.FAIL : STATUS.BLOCKED,
            summary: `Chromium network stack rejected the intercepted chain (${chromiumViaProxy.code})`
          }
    )
    const appOk = probe.app?.ok === true
    const trusted = nodeViaProxy.authorized && (probe.app == null || appOk)
    parts.push(
      !nodeDirect.authorized
        ? {
            id: 'node-trusts-os-store',
            status: STATUS.BLOCKED,
            summary: `control failed: Node could not reach the host without the proxy (${nodeDirect.code})`
          }
        : trusted
          ? {
              id: 'node-trusts-os-store',
              status: STATUS.PASS,
              summary: probe.app
                ? 'MEASURED: Electron main-process Node TLS TRUSTS the OS store (raw TLS and the app request both accepted the intercepted chain)'
                : 'MEASURED: Electron main-process Node TLS TRUSTS the OS store (accepted the intercepted chain)'
            }
          : {
              id: 'node-trusts-os-store',
              status: interceptionActive && caInstalled ? STATUS.FAIL : STATUS.BLOCKED,
              summary: `MEASURED: Electron main-process Node TLS does NOT trust the OS store (raw ${nodeViaProxy.code ?? 'ok'}, app ${probe.app ? (probe.app.code ?? 'ok') : 'no seam'})`
            }
    )
  }
  parts.push(classificationPart({ classificationCodePresent, caRemoved, probeWithoutCa }))
  return parts
}

/** The live classification row: what the app itself reports for a request through the proxy once its CA is gone. */
function classificationPart({ classificationCodePresent, caRemoved, probeWithoutCa }) {
  const id = 'tls-inspection-classification'
  if (!classificationCodePresent) {
    return {
      id,
      status: STATUS.BLOCKED,
      summary:
        'no tls_inspection classification exists in src/ at this commit, so the app has nothing honest to report yet'
    }
  }
  if (!caRemoved) {
    return {
      id,
      status: STATUS.BLOCKED,
      summary: 'the proxy CA could not be removed from the machine store, so the untrusted case was not measured'
    }
  }
  const app = probeWithoutCa?.app
  if (!app) {
    return {
      id,
      status: STATUS.BLOCKED,
      summary: 'no app-level seam answered (not a QA-identity build, or the inspector was unavailable)'
    }
  }
  if (app.ok) {
    return {
      id,
      status: STATUS.BLOCKED,
      summary: 'control failed: the app still reached the host through the proxy after its CA was removed'
    }
  }
  return app.classifiedTlsInspection
    ? {
        id,
        status: STATUS.PASS,
        summary: `MEASURED: with the CA removed the app's request failed (${app.code}) and the app classified it as tls_inspection`
      }
    : {
        id,
        status: STATUS.FAIL,
        summary: `MEASURED: with the CA removed the app's request failed (${app.code}) but was NOT classified as tls_inspection`
      }
}

/** Flatten a probe result to codes and booleans for the record (no URLs, no certificate fields). */
export function tlsEvidence(probe, probeWithoutCa = null) {
  if (!probe) return null
  const app = (p) =>
    p?.app
      ? { ok: p.app.ok, status: p.app.status, code: p.app.code, classifiedTlsInspection: p.app.classifiedTlsInspection }
      : null
  return {
    app: app(probe),
    appWithoutCa: app(probeWithoutCa),
    nodeDirect: {
      authorized: probe.nodeDirect.authorized,
      code: probe.nodeDirect.code
    },
    nodeViaProxy: {
      authorized: probe.nodeViaProxy.authorized,
      code: probe.nodeViaProxy.code
    },
    chromiumViaProxy: {
      ok: probe.chromiumViaProxy.ok,
      status: probe.chromiumViaProxy.status,
      code: probe.chromiumViaProxy.code
    }
  }
}

/* ---------------------------------------------------------------------------------------------------------- */
/* Long paths                                                                                                  */
/* ---------------------------------------------------------------------------------------------------------- */

/** Parse `reg query ... /v LongPathsEnabled` output to 0, 1 or null. */
export function parseLongPathsValue(text) {
  const match = /LongPathsEnabled\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(String(text))
  return match ? Number.parseInt(match[1], 16) : null
}

/** Verdict part for one LongPathsEnabled mode. */
export function longPathPart({ mode, readback, pathLength, launch }) {
  const id = `long-paths-enabled-${mode}`
  if (readback !== mode) {
    return {
      id,
      status: STATUS.BLOCKED,
      summary: `could not set LongPathsEnabled=${mode} (read back ${String(readback)})`
    }
  }
  if (launch.result === 'pass') {
    return {
      id,
      status: STATUS.PASS,
      summary: `launch, quit and census passed on a ${pathLength}-character userData path`
    }
  }
  if (launch.result === 'blocked')
    return {
      id,
      status: STATUS.BLOCKED,
      summary: 'the runner could not perform the launch'
    }
  return {
    id,
    status: STATUS.FAIL,
    summary: `launch failed on a ${pathLength}-character userData path: ${launch.failures.join(',')}`
  }
}

/** Graded part for one production launch: no ASKTOTO_USERDATA, profile longer than MAX_PATH. */
export function productionProfilePart(launch) {
  const id = 'long-paths-production-profile'
  if (launch.askTotoUserData !== false) {
    return { id, status: STATUS.FAIL, summary: 'production launch set ASKTOTO_USERDATA' }
  }
  if (!(launch.pathLength > 260)) {
    return { id, status: STATUS.FAIL, summary: 'production profile was not longer than 260 characters' }
  }
  if (launch.result === 'pass') {
    return {
      id,
      status: STATUS.PASS,
      summary: `launch, quit and census passed on a ${launch.pathLength}-character default profile`
    }
  }
  if (launch.result === 'blocked') {
    return { id, status: STATUS.BLOCKED, summary: 'the runner could not perform the launch' }
  }
  const failures = Array.isArray(launch.failures) ? launch.failures.join(',') : ''
  return { id, status: STATUS.FAIL, summary: `production profile launch failed: ${failures}` }
}

/** File the app leaves under os.tmpdir() when it quits during startup (src/main/lifecycle/startup-reason.ts). */
export const STARTUP_REASON_FILE = 'metis-startup-reason.json'

const REASON_CODES = new Set(['unsupported_os', 'single_instance_lock_denied', 'profile_path_too_long'])
const SAFE_ERR = /^[A-Za-z0-9_]{1,32}$/

/**
 * Parse the app's startup-reason line into a closed, content-free shape; anything unexpected is dropped. Null when the
 * text is absent or is not a known reason.
 */
export function parseStartupReason(text) {
  let raw
  try {
    raw = JSON.parse(
      String(text ?? '')
        .trim()
        .split('\n')
        .pop() ?? ''
    )
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object' || !REASON_CODES.has(raw.code)) return null
  const err = (v) => (typeof v === 'string' && SAFE_ERR.test(v) ? v : null)
  return {
    code: raw.code,
    platform: err(raw.platform),
    userDataLength: Number.isInteger(raw.userDataLength) ? raw.userDataLength : null,
    probe:
      raw.probe && typeof raw.probe === 'object' ? { mkdir: err(raw.probe.mkdir), write: err(raw.probe.write) } : null
  }
}

/** Does the executable's embedded manifest declare `longPathAware`? `declared` is null when it is not mentioned at all. */
export function longPathAwareInManifest(buffer) {
  const match = /longPathAware\s*>\s*(true|false)/i.exec(Buffer.from(buffer).toString('latin1'))
  return match ? { declared: true, value: match[1].toLowerCase() === 'true' } : { declared: false, value: null }
}

/* ---------------------------------------------------------------------------------------------------------- */
/* DPAPI                                                                                                       */
/* ---------------------------------------------------------------------------------------------------------- */

/** Verdict parts from the owner-control and other-user probe results (dpapi-probe.mjs output objects). */
export function dpapiParts({ owner, other, copiedFiles }) {
  const parts = []
  const control = owner && owner.outcome === 'decrypted' && owner.plaintextMatches === true && owner.fileIsV10 === true
  parts.push(
    control
      ? {
          id: 'owner-control',
          status: STATUS.PASS,
          summary: 'the user that ran the app decrypts its own key file end to end'
        }
      : {
          id: 'owner-control',
          status: STATUS.BLOCKED,
          summary: `positive control failed (${owner ? `${owner.outcome}:${owner.code}` : 'no result'}), so a denial elsewhere proves nothing`
        }
  )
  if (!other) {
    parts.push({
      id: 'other-user-denied',
      status: STATUS.BLOCKED,
      summary: 'no probe result for the other user'
    })
  } else if (other.outcome === 'decrypted') {
    parts.push({
      id: 'other-user-denied',
      status: STATUS.FAIL,
      summary: 'a different Windows user DECRYPTED the copied key file'
    })
  } else if (other.outcome === 'denied' && other.dpapiRoundtrip === true) {
    parts.push({
      id: 'other-user-denied',
      status: control ? STATUS.PASS : STATUS.BLOCKED,
      summary: `DPAPI refused the copied master key for the other user (${copiedFiles} file(s) copied; the user's own DPAPI works)`
    })
  } else {
    parts.push({
      id: 'other-user-denied',
      status: STATUS.BLOCKED,
      summary: `inconclusive: other user outcome ${other.outcome}:${other.code}, own DPAPI round trip ${String(other.dpapiRoundtrip)}`
    })
  }
  return parts
}
