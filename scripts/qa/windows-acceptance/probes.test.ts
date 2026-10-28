import { describe, expect, it } from 'vitest'
import {
  DEFENDER_STATUS_SCRIPT,
  defenderParts,
  dpapiParts,
  exclusionsCovering,
  longPathAwareInManifest,
  longPathPart,
  parseStartupReason,
  parseDefenderStatus,
  parseLongPathsValue,
  writableFolderParts,
  tlsAppProbeExpression,
  tlsEvidence,
  tlsInspectionCodePresent,
  tlsParts,
  tlsProbeExpression
} from './probes.mjs'

const okLaunch = { result: 'pass', failures: [] as string[] }

describe('parseDefenderStatus', () => {
  it('reads the one JSON line', () => {
    const status = parseDefenderStatus(
      JSON.stringify({
        available: true,
        realTime: true,
        antivirus: true,
        service: true,
        tamper: false,
        exclusionPaths: 'C:\\x',
        engine: '1',
        signatures: '2'
      })
    )
    expect(status).toMatchObject({
      available: true,
      realTime: true,
      exclusionPaths: ['C:\\x']
    })
  })
  it('treats missing, bad or unavailable output as unavailable', () => {
    expect(parseDefenderStatus('')).toMatchObject({
      available: false,
      error: 'NoOutput'
    })
    expect(parseDefenderStatus('{nope')).toMatchObject({
      available: false,
      error: 'BadOutput'
    })
    expect(parseDefenderStatus('{"available":false,"error":"CimException"}')).toEqual({
      available: false,
      error: 'CimException'
    })
  })
  it('keeps the status script free of anything but Defender state', () => {
    expect(DEFENDER_STATUS_SCRIPT).toContain('RealTimeProtectionEnabled')
    expect(DEFENDER_STATUS_SCRIPT).not.toMatch(/ThreatName|Resources/)
  })
})

describe('exclusionsCovering', () => {
  it('matches an ancestor or equal path, case-insensitively, and ignores wildcards', () => {
    expect(
      exclusionsCovering(
        ['C:\\', 'D:\\a', 'c:\\users\\runner\\temp\\', 'C:\\other', 'C:\\*'],
        ['D:\\a\\repo', 'C:\\Users\\runner\\Temp']
      )
    ).toEqual(['C:\\', 'D:\\a', 'c:\\users\\runner\\temp\\'])
  })
})

describe('defenderParts', () => {
  const on = {
    available: true,
    realTime: true,
    antivirus: true,
    service: true,
    tamper: false
  }
  it('passes only when protection is on, nothing is excluded, install and scan are clean and the app launches', () => {
    const parts = defenderParts({
      after: on,
      covering: [],
      installExit: 0,
      threats: 0,
      launch: okLaunch
    })
    expect(parts.every((p: { status: string }) => p.status === 'PASS')).toBe(true)
    expect(parts.map((p: { id: string }) => p.id)).toContain('realtime-protection')
  })
  it('is BLOCKED, not PASS, when real-time protection is off or Defender is unavailable', () => {
    const off = defenderParts({
      after: { ...on, realTime: false },
      covering: [],
      installExit: 0,
      threats: 0,
      launch: okLaunch
    })
    expect(off.find((p: { id: string }) => p.id === 'realtime-protection')!.status).toBe('BLOCKED')
    const gone = defenderParts({
      after: { available: false, error: 'X' },
      covering: [],
      installExit: 0,
      threats: 0,
      launch: okLaunch
    })
    expect(gone.find((p: { id: string }) => p.id === 'realtime-protection')!.status).toBe('BLOCKED')
  })
  it('is BLOCKED while an exclusion covers the paths, FAIL on a threat or a failed install or launch', () => {
    const parts = defenderParts({
      after: on,
      covering: ['C:\\'],
      installExit: 1,
      threats: 2,
      launch: { result: 'fail', failures: ['quit_timeout'] }
    })
    const by = (id: string) => parts.find((p: { id: string }) => p.id === id)!.status
    expect(by('no-exclusion-cover')).toBe('BLOCKED')
    expect(by('install-under-defender')).toBe('FAIL')
    expect(by('scan-clean')).toBe('FAIL')
    expect(by('launch-under-defender')).toBe('FAIL')
  })
})

describe('writableFolderParts', () => {
  const okControl = { setup: 'ok', aclRead: true, verify: 'ok', prepare: 'resolved' }
  const refused = { setup: 'ok', usersWriteAce: true, verify: 'untrusted_acl', prepare: 'untrusted_acl' }
  const status = (parts: Array<{ id: string; status: string }>) =>
    Object.fromEntries(parts.map((p) => [p.id, p.status]))

  it('passes only when the control is admitted and both writable fixtures are refused for the ACL', () => {
    expect(status(writableFolderParts({ control: okControl, writableFolder: refused, writableFile: refused }))).toEqual(
      {
        'control-admin-only-admitted': 'PASS',
        'refused-writable-folder': 'PASS',
        'refused-writable-file': 'PASS'
      }
    )
  })

  it('FAILS when a user-writable folder or file is admitted', () => {
    const admitted = { setup: 'ok', usersWriteAce: true, verify: 'ok', prepare: 'resolved' }
    const s = status(writableFolderParts({ control: okControl, writableFolder: admitted, writableFile: refused }))
    expect(s['refused-writable-folder']).toBe('FAIL')
    expect(s['refused-writable-file']).toBe('PASS')
  })

  it('FAILS a refusal for the wrong reason instead of crediting it', () => {
    const wrong = { setup: 'ok', usersWriteAce: true, verify: 'not_pinned', prepare: 'not_pinned' }
    expect(
      status(writableFolderParts({ control: okControl, writableFolder: wrong, writableFile: refused }))[
        'refused-writable-folder'
      ]
    ).toBe('FAIL')
  })

  it('never credits a refusal when the admin-only control was not admitted (a failed ACL probe refuses everything)', () => {
    const s = status(
      writableFolderParts({
        control: { setup: 'ok', aclRead: false, verify: 'untrusted_acl', prepare: 'untrusted_acl' },
        writableFolder: refused,
        writableFile: refused
      })
    )
    expect(s).toEqual({
      'control-admin-only-admitted': 'BLOCKED',
      'refused-writable-folder': 'BLOCKED',
      'refused-writable-file': 'BLOCKED'
    })
  })

  it('is BLOCKED, not credited, when the fixture did not establish a Users write ACE', () => {
    const noAce = { setup: 'ok', usersWriteAce: false, verify: 'untrusted_acl', prepare: 'untrusted_acl' }
    expect(
      status(writableFolderParts({ control: okControl, writableFolder: noAce, writableFile: refused }))[
        'refused-writable-folder'
      ]
    ).toBe('BLOCKED')
  })

  it('FAILS when the probe wrote nothing', () => {
    expect(status(writableFolderParts(null))).toEqual({ 'live-probe': 'FAIL' })
  })
})

describe('tlsInspectionCodePresent', () => {
  it('finds the classification code', () => {
    expect(tlsInspectionCodePresent(['a', "code: 'tls_inspection'"])).toBe(true)
    expect(tlsInspectionCodePresent(['a', 'b'])).toBe(false)
  })
})

describe('tlsProbeExpression', () => {
  it('is a syntactically valid async expression for the given port and host', () => {
    const expression = tlsProbeExpression({
      proxyPort: 18080,
      host: 'example.com'
    })
    expect(() => new Function(`return ${expression}`)).not.toThrow()
    expect(expression).toContain('18080')
    expect(expression).toContain('example.com')
  })
  it('rejects a bad port or host', () => {
    expect(() => tlsProbeExpression({ proxyPort: 0, host: 'example.com' })).toThrow()
    expect(() => tlsProbeExpression({ proxyPort: 80, host: 'a b;' })).toThrow()
  })
  it('returns only codes, never a certificate or body', () => {
    const expression = tlsProbeExpression({
      proxyPort: 18080,
      host: 'example.com'
    })
    expect(expression).not.toMatch(/getPeerCertificate|\.text\(|\.json\(|\.body/)
  })
})

describe('tlsAppProbeExpression', () => {
  it('is a valid async expression that calls the QA seam and returns codes only', () => {
    const expression = tlsAppProbeExpression({ proxyPort: 18080, host: 'example.com' })
    expect(() => new Function(`return ${expression}`)).not.toThrow()
    expect(expression).toContain('METIS_QA_TLS_PROBE')
    expect(expression).not.toMatch(/getPeerCertificate|\.text\(|\.json\(|\.body/)
    expect(() => tlsAppProbeExpression({ proxyPort: 0, host: 'example.com' })).toThrow()
  })
})

describe('tlsParts', () => {
  const probe = {
    nodeDirect: { authorized: true, code: null },
    nodeViaProxy: { authorized: false, code: 'SELF_SIGNED_CERT_IN_CHAIN' },
    chromiumViaProxy: { ok: true, status: 200, code: null }
  }
  const by = (parts: { id: string; status: string; summary: string }[], id: string) => parts.find((p) => p.id === id)!
  it('FAILs when Node rejects an intercepted chain whose CA is in the machine store, and keeps the classification BLOCKED while no code exists', () => {
    const parts = tlsParts({
      caInstalled: true,
      interceptionActive: true,
      probe,
      classificationCodePresent: false
    })
    expect(by(parts, 'chromium-trusts-os-store').status).toBe('PASS')
    expect(by(parts, 'node-trusts-os-store').status).toBe('FAIL')
    expect(by(parts, 'node-trusts-os-store').summary).toContain('does NOT trust')
    expect(by(parts, 'tls-inspection-classification').status).toBe('BLOCKED')
    expect(by(parts, 'tls-inspection-classification').summary).toContain('no tls_inspection classification')
  })
  it('PASSes Node trust only when both raw TLS and the app request accept the intercepted chain', () => {
    const accepted = {
      ...probe,
      nodeViaProxy: { authorized: true, code: null },
      app: { ok: true, status: 200, code: null, classifiedTlsInspection: false }
    }
    const parts = tlsParts({
      caInstalled: true,
      interceptionActive: true,
      probe: accepted,
      classificationCodePresent: true
    })
    expect(by(parts, 'node-trusts-os-store').status).toBe('PASS')
    expect(by(parts, 'node-trusts-os-store').summary).toContain('TRUSTS')
    const appRejects = {
      ...accepted,
      app: { ok: false, status: null, code: 'SELF_SIGNED_CERT_IN_CHAIN', classifiedTlsInspection: true }
    }
    expect(
      by(
        tlsParts({ caInstalled: true, interceptionActive: true, probe: appRejects, classificationCodePresent: true }),
        'node-trusts-os-store'
      ).status
    ).toBe('FAIL')
  })
  it('classification PASSes only on a measured, classified failure with the CA removed', () => {
    const base = { caInstalled: true, interceptionActive: true, probe, classificationCodePresent: true }
    const failed = {
      app: { ok: false, status: null, code: 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', classifiedTlsInspection: true }
    }
    const row = (extra: object) => by(tlsParts({ ...base, ...extra }), 'tls-inspection-classification')
    expect(row({ caRemoved: true, probeWithoutCa: failed }).status).toBe('PASS')
    expect(
      row({ caRemoved: true, probeWithoutCa: { app: { ...failed.app, classifiedTlsInspection: false } } }).status
    ).toBe('FAIL')
    expect(
      row({
        caRemoved: true,
        probeWithoutCa: { app: { ok: true, status: 200, code: null, classifiedTlsInspection: false } }
      }).status
    ).toBe('BLOCKED')
    expect(row({ caRemoved: false, probeWithoutCa: failed }).status).toBe('BLOCKED')
    expect(row({ caRemoved: true, probeWithoutCa: { app: null } }).status).toBe('BLOCKED')
    expect(row({ caRemoved: true, probeWithoutCa: null }).status).toBe('BLOCKED')
  })
  it('FAILs when Chromium rejects a chain whose CA is in the machine store', () => {
    const parts = tlsParts({
      caInstalled: true,
      interceptionActive: true,
      probe: {
        ...probe,
        chromiumViaProxy: {
          ok: false,
          status: null,
          code: 'net::ERR_CERT_AUTHORITY_INVALID'
        }
      },
      classificationCodePresent: false
    })
    expect(by(parts, 'chromium-trusts-os-store').status).toBe('FAIL')
  })
  it('is BLOCKED without a control or without a probe', () => {
    const noControl = tlsParts({
      caInstalled: true,
      interceptionActive: true,
      probe: { ...probe, nodeDirect: { authorized: false, code: 'timeout' } },
      classificationCodePresent: false
    })
    expect(by(noControl, 'node-trusts-os-store').status).toBe('BLOCKED')
    const none = tlsParts({
      caInstalled: false,
      interceptionActive: false,
      probe: null,
      classificationCodePresent: false
    })
    expect(by(none, 'ca-in-machine-store').status).toBe('BLOCKED')
    expect(by(none, 'chromium-trusts-os-store').status).toBe('BLOCKED')
  })
  it('flattens evidence to codes', () => {
    expect(tlsEvidence(probe)?.nodeViaProxy).toEqual({
      authorized: false,
      code: 'SELF_SIGNED_CERT_IN_CHAIN'
    })
    expect(tlsEvidence(null)).toBeNull()
  })
})

describe('long paths', () => {
  it('parses reg query output', () => {
    expect(parseLongPathsValue('    LongPathsEnabled    REG_DWORD    0x1\r\n')).toBe(1)
    expect(parseLongPathsValue('    LongPathsEnabled    REG_DWORD    0x0')).toBe(0)
    expect(parseLongPathsValue('ERROR: not found')).toBeNull()
  })
  it('is BLOCKED when the value could not be set, otherwise follows the launch', () => {
    expect(longPathPart({ mode: 0, readback: 1, pathLength: 300, launch: okLaunch }).status).toBe('BLOCKED')
    expect(longPathPart({ mode: 1, readback: 1, pathLength: 300, launch: okLaunch }).status).toBe('PASS')
    expect(
      longPathPart({
        mode: 0,
        readback: 0,
        pathLength: 300,
        launch: { result: 'fail', failures: ['renderer_not_ready'] }
      }).status
    ).toBe('FAIL')
  })
})

describe('startup reason and manifest probes', () => {
  it('keeps only codes from the app startup-reason line', () => {
    const line = JSON.stringify({
      code: 'single_instance_lock_denied',
      platform: 'win32',
      userDataLength: 315,
      probe: { mkdir: 'ok', write: 'ENOENT' },
      path: 'C:\\secret',
      pid: 4
    })
    expect(parseStartupReason(`${line}\n`)).toEqual({
      code: 'single_instance_lock_denied',
      platform: 'win32',
      userDataLength: 315,
      probe: { mkdir: 'ok', write: 'ENOENT' }
    })
    expect(parseStartupReason('not json')).toBeNull()
    expect(parseStartupReason('{"code":"made_up"}')).toBeNull()
    expect(parseStartupReason(null)).toBeNull()
  })
  it('reads longPathAware from manifest bytes', () => {
    expect(longPathAwareInManifest(Buffer.from('<ws2:longPathAware>true</ws2:longPathAware>'))).toEqual({
      declared: true,
      value: true
    })
    expect(longPathAwareInManifest(Buffer.from('<a>false-ish</a>'))).toEqual({ declared: false, value: null })
  })
})

describe('dpapiParts', () => {
  const owner = {
    outcome: 'decrypted',
    code: null,
    plaintextMatches: true,
    fileIsV10: true,
    dpapiRoundtrip: true
  }
  const by = (parts: { id: string; status: string }[], id: string) => parts.find((p) => p.id === id)!.status
  it('passes when the owner decrypts and the other user is denied with a working DPAPI of its own', () => {
    const parts = dpapiParts({
      owner,
      other: {
        outcome: 'denied',
        code: 'CryptographicException',
        dpapiRoundtrip: true
      },
      copiedFiles: 2
    })
    expect(by(parts, 'owner-control')).toBe('PASS')
    expect(by(parts, 'other-user-denied')).toBe('PASS')
  })
  it('fails if the other user decrypts', () => {
    const parts = dpapiParts({
      owner,
      other: { outcome: 'decrypted', code: null, dpapiRoundtrip: true },
      copiedFiles: 1
    })
    expect(by(parts, 'other-user-denied')).toBe('FAIL')
  })
  it('does not count a denial as proof when the positive control failed or the other user has no DPAPI', () => {
    const badOwner = dpapiParts({
      owner: { ...owner, outcome: 'error' },
      other: { outcome: 'denied', code: 'x', dpapiRoundtrip: true },
      copiedFiles: 1
    })
    expect(by(badOwner, 'owner-control')).toBe('BLOCKED')
    expect(by(badOwner, 'other-user-denied')).toBe('BLOCKED')
    const noDpapi = dpapiParts({
      owner,
      other: { outcome: 'denied', code: 'x', dpapiRoundtrip: false },
      copiedFiles: 1
    })
    expect(by(noDpapi, 'other-user-denied')).toBe('BLOCKED')
    expect(by(dpapiParts({ owner: null, other: null, copiedFiles: 0 }), 'other-user-denied')).toBe('BLOCKED')
  })
})
