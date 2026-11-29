import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join, sep } from 'node:path'
import {
  GIBIBYTE,
  MIN_FREE_BYTES,
  OwnedSet,
  REFUSED_PORTS,
  assertArgvAllowed,
  assertDebugPort,
  assertFreeBytes,
  assertIsolatedUserData,
  assertLaunchPath,
  assertLoopbackOnly,
  assertNoOtherMetisInstances,
  assertSameCommand,
  assertSignalPid,
  evidenceFileAllowed,
  findOtherMetisInstances,
  isForbiddenLaunchPath,
  parseDfAvailableBytes,
  parsePsRssCpu,
  planStop,
  resolvePort,
  runWithForgeTimeout,
  scrubEnv,
  signalOwned
} from './guards.mjs'
import { alignEnergy, buildChildEnv, canDeleteProfile, lsofNetworkArgs, launchArgs, parseTopSample, sampleOwnedEndpoints, signalsForStop, sumRss } from './launch.mjs'
import { assertListenerOwned, assertPortFree } from './cdp.mjs'
import { assertExpressionSafe, clickLabelExpression, pageProbeExpression, saveDraftExpression } from './cdp.mjs'
import { SHORT_SOAK_DEFAULT_MS, main, parseArgs, wallFor } from './run.mjs'
import { CASES } from './evaluate.mjs'
import { assertEvidenceDir, assertNoSymlinkAncestors, assertOutAllow, isMetisAppCommand, prepareEvidenceDir, scrubLogText, setEvidenceRoot } from './guards.mjs'
import { writeText } from './report.mjs'
import {
  assertNoUnmeasuredPass,
  countMeasuredPasses,
  publishStatus,
  summaryMarkdown,
  writeReport
} from './report.mjs'

const HOME = '/Users/tony'

test('debug port defaults to 9461 and allows only 9462', () => {
  assert.equal(resolvePort(undefined), 9461)
  assert.equal(assertDebugPort(9461), 9461)
  assert.equal(assertDebugPort('9462'), 9462)
  assert.throws(() => assertDebugPort(9460), /not allowed/)
  assert.throws(() => assertDebugPort(9222), /not allowed/)
})

test('refuses reserved debug ports 9334, 9341-9342 and 9351-9354', () => {
  assert.deepEqual(REFUSED_PORTS, [9334, 9341, 9342, 9351, 9352, 9353, 9354])
  for (const port of REFUSED_PORTS) {
    assert.throws(() => assertDebugPort(port), (error) => error.code === 'STRESS_PORT_REFUSED')
  }
})

test('disk check requires 6 GiB and parses df -k', () => {
  assert.equal(MIN_FREE_BYTES, 6 * GIBIBYTE)
  assert.equal(assertFreeBytes(6 * GIBIBYTE), 6 * GIBIBYTE)
  assert.throws(() => assertFreeBytes(6 * GIBIBYTE - 1), (error) => error.code === 'STRESS_DISK')
  const linux = [
    'Filesystem     1K-blocks    Used Available Use% Mounted on',
    '/dev/vdc       265591976 7927972 6291456   3% /'
  ].join('\n')
  assert.equal(parseDfAvailableBytes(linux), 6291456 * 1024)
  const mac = [
    'Filesystem 1024-blocks Used Available Capacity iused ifree %iused Mounted on',
    '/dev/disk1s1 100 10 6291455 8% 1 2 0% /System/Volumes/Data'
  ].join('\n')
  assert.equal(parseDfAvailableBytes(mac), 6291455 * 1024)
  assert.throws(() => assertFreeBytes(parseDfAvailableBytes(mac)), /6 GiB/)
  const spaced = '/dev/disk1s1 1000 100 9000000 10% /Volumes/My Disk\n'
  assert.equal(parseDfAvailableBytes(spaced), 9000000 * 1024)
})

test('PID ownership signals only launched pids and never a process group', () => {
  const owned = new OwnedSet()
  owned.add(42)
  const calls = []
  signalOwned(42, 'SIGTERM', owned, (pid, signal) => calls.push({ pid, signal }))
  assert.throws(() => signalOwned(7, 'SIGKILL', owned, () => calls.push('foreign')), (error) => error.code === 'STRESS_PID')
  assert.throws(() => signalOwned(-42, 'SIGKILL', owned, () => {}), /positive/)
  assert.throws(() => signalOwned(0, 'SIGTERM', owned, () => {}), /positive/)
  assert.deepEqual(calls, [{ pid: 42, signal: 'SIGTERM' }])
  const plan = planStop(42, owned, [43])
  assert.deepEqual(
    plan.map((step) => step.pid),
    [42, 42, 43]
  )
  assert.deepEqual(plan.map((step) => step.signal), ['SIGTERM', 'SIGKILL', 'SIGKILL'])
  assert.equal(plan[0].waitMs, 10_000)
  assert.throws(() => planStop(99, owned), /did not launch/)
  assert.throws(() => assertSignalPid(43, new OwnedSet()), /did not launch/)
})

test('a recycled pid is not signaled when its command changed', () => {
  assert.throws(
    () => assertSameCommand({ pid: 42, command: '/tmp/Metis.app/Contents/MacOS/Metis' }, { pid: 42, command: '/usr/bin/unrelated' }),
    (error) => error.code === 'STRESS_PID'
  )
  assert.doesNotThrow(() =>
    assertSameCommand(
      { pid: 42, command: '/tmp/Metis.app/Contents/MacOS/Metis' },
      { pid: 42, command: '/tmp/Metis.app/Contents/MacOS/Metis' }
    )
  )
})

test('launch paths refuse Applications, Developer/Metis* and ~/dev', () => {
  assert.equal(isForbiddenLaunchPath('/Applications/Metis.app', HOME), '/Applications')
  assert.equal(isForbiddenLaunchPath('/Users/tony/Developer/Metis/Metis.app', HOME), '~/Developer/Metis*')
  assert.equal(isForbiddenLaunchPath('/Users/tony/Developer/Metis-fork/app', HOME), '~/Developer/Metis*')
  assert.equal(isForbiddenLaunchPath('/Users/tony/dev/checkout/Metis.app', HOME), '~/dev/*')
  assert.equal(isForbiddenLaunchPath('/tmp/Metis.app', HOME), null)
  assert.equal(isForbiddenLaunchPath('/Users/tony/Developer/Other/Metis.app', HOME), null)
  assert.throws(() => assertLaunchPath('/Applications/Metis.app', HOME), (error) => error.code === 'STRESS_PATH')
  assert.throws(() => assertLaunchPath('Metis.app', HOME), /absolute/)
})

test('user-data-dir must stay inside the isolated temp root', () => {
  const root = mkdtempSync(join(tmpdir(), 'metis-stress-guard-'))
  try {
    const profile = join(root, 'user-data')
    assert.equal(assertIsolatedUserData(profile, root, HOME), profile)
    assert.throws(() => assertIsolatedUserData('/Users/tony/Library/Application Support/Metis', root, HOME), /real profile/)
    assert.throws(() => assertIsolatedUserData('/tmp/somewhere-else', root, HOME), /outside/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('commands refuse ci_motion_profile, pkill, killall, Gatekeeper and keychain tools', () => {
  assert.throws(() => assertArgvAllowed(['python3', 'scripts/ci_motion_profile.py']), /ci_motion_profile/)
  assert.throws(() => assertArgvAllowed(['/bin/pkill', '-f', 'Metis']), /pkill/)
  assert.throws(() => assertArgvAllowed(['killall', 'Metis']), /killall/)
  assert.throws(() => assertArgvAllowed(['spctl', '--master-disable']), /Gatekeeper|spctl/)
  assert.throws(() => assertArgvAllowed(['tccutil', 'reset', 'Microphone']), /tccutil/)
  assert.throws(() => assertArgvAllowed(['security', 'find-generic-password', '-s', 'Metis']), /keychain|security/)
  assert.throws(() => assertArgvAllowed(['open', '-a', 'Metis']), /open/)
  assert.doesNotThrow(() => assertArgvAllowed(['ps', '-o', 'rss=', '-p', '42']))
  assert.doesNotThrow(() => assertArgvAllowed(['leaks', '42']))
  assert.doesNotThrow(() => assertArgvAllowed(['footprint', '42']))
})

test('child env drops provider secrets and pins the isolated profile', () => {
  const env = buildChildEnv(
    { PATH: '/usr/bin', OPENAI_API_KEY: 'sk-test', GITHUB_TOKEN: 'gh', HOME: HOME, ASKTOTO_ALLOW_NO_SSO: '1' },
    { userData: '/tmp/metis-stress-user', tmp: '/tmp/metis-stress-tmp' }
  )
  assert.equal(env.PATH.endsWith(`${delimiter}/usr/bin`) || env.PATH.endsWith('/usr/bin'), true)
  assert.equal(env.PATH.split(delimiter)[0].endsWith(`${sep}bin`), true)
  assert.equal(env.OPENAI_API_KEY, undefined)
  assert.equal(env.GITHUB_TOKEN, undefined)
  assert.equal(env.ASKTOTO_ALLOW_NO_SSO, undefined)
  assert.equal(env.ASKTOTO_USERDATA, '/tmp/metis-stress-user')
  assert.equal(env.HOME, '/tmp/metis-stress-tmp')
  assert.equal(env.ASKTOTO_LOCAL_KEYSTORE, '1')
  assert.equal(env.TMPDIR, '/tmp/metis-stress-tmp')
  const scrubbed = scrubEnv({ AWS_SECRET_ACCESS_KEY: 'x', LANG: 'en_US.UTF-8' })
  assert.equal(scrubbed.AWS_SECRET_ACCESS_KEY, undefined)
  assert.equal(scrubbed.LANG, 'en_US.UTF-8')
})

test('launch args isolate user-data and the debug port', () => {
  const args = launchArgs({ userData: '/tmp/metis-stress-user', port: 9461, wavPath: '/tmp/synthetic.wav', argsApp: null })
  assert.ok(args.includes('--user-data-dir=/tmp/metis-stress-user'))
  assert.ok(args.includes('--remote-debugging-port=9461'))
  assert.ok(args.includes('--remote-debugging-address=127.0.0.1'))
  assert.equal(args.some((arg) => arg.includes('ci_motion_profile')), false)
})

test('other Metis app processes block a run, the harness script does not', () => {
  const text = [
    '11 /Applications/Metis.app/Contents/MacOS/Metis --remote-debugging-port=9334',
    '22 node /Users/tony/Developer/Metis/resources/metis/scripts/stress/run.mjs --dry-run',
    '33 /tmp/Metis.app/Contents/MacOS/Metis'
  ].join('\n')
  const hits = findOtherMetisInstances(text, new Set([22]))
  assert.deepEqual(hits.map((hit) => hit.pid), [11, 33])
  assert.throws(() => assertNoOtherMetisInstances(text, new Set([22])), /another Metis/)
  assert.doesNotThrow(() => assertNoOtherMetisInstances('22 node /repo/Metis/scripts/stress/run.mjs', new Set([22])))
})

test('non-loopback sockets abort the case', () => {
  assert.doesNotThrow(() => assertLoopbackOnly('TCP 127.0.0.1:9461->127.0.0.1:5555'))
  assert.doesNotThrow(() => assertLoopbackOnly('TCP [::1]:1->[::1]:2'))
  assert.throws(() => assertLoopbackOnly('TCP 127.0.0.1:5555->1.2.3.4:443'), (error) => error.code === 'STRESS_NETWORK')
})

test('evidence collection skips databases and session stores', () => {
  assert.equal(evidenceFileAllowed('logs/main.log'), true)
  assert.equal(evidenceFileAllowed('Cookies'), false)
  assert.equal(evidenceFileAllowed('Session Storage/0001.ldb'), false)
  assert.equal(evidenceFileAllowed('brain/index.sqlite'), false)
})

test('ps and top parsers read rss, cpu and energy', () => {
  assert.deepEqual(parsePsRssCpu('  2048  1.5\n'), { rssBytes: 2048 * 1024, cpuPercent: 1.5 })
  assert.deepEqual(parseTopSample('123 1.0 400M 2.5\n99 9 1 9\n', 123), [{ cpuPercent: 1, energyImpact: 2.5 }])
})

test('CDP expressions cannot sign in or grant OS permissions', () => {
  const probe = pageProbeExpression()
  assert.equal(probe.includes('signIn'), false)
  assert.equal(probe.includes('requestPermissions'), false)
  assert.throws(() => clickLabelExpression('Sign in'), /refuse to click/)
  assert.throws(() => clickLabelExpression('Allow'), /refuse to click/)
  const cancel = clickLabelExpression('Cancel')
  assert.equal(cancel.includes('cloud-speech-consent-title'), true)
  assert.throws(() => assertExpressionSafe('window.toto.signIn()'), /signIn/)
  const draft = saveDraftExpression({ title: 'synthetic', mode: 'general', startedAt: 1, lines: [] })
  assert.equal(draft.includes('saveDraftTranscript'), true)
  assert.equal(draft.includes('signIn'), false)
})

test('a timeout is retried once and then becomes an infrastructure error', async () => {
  let calls = 0
  const outcome = await runWithForgeTimeout(
    () => {
      calls += 1
      return new Promise(() => {})
    },
    { timeoutMs: 20 }
  )
  assert.equal(calls, 1)
  assert.equal(outcome.outcome, 'infra-error')
  assert.match(outcome.error.message, /retry refused/)
  assert.equal(outcome.error.code, 'STRESS_TIMEOUT')
})

test('a non-timeout error is not retried and a second attempt can succeed', async () => {
  let failed = 0
  const once = await runWithForgeTimeout(
    () => {
      failed += 1
      throw Object.assign(new Error('boom'), { code: 'STRESS_FAIL' })
    },
    { timeoutMs: 50 }
  )
  assert.equal(failed, 1)
  assert.equal(once.outcome, 'error')
  let attempts = 0
  const recovered = await runWithForgeTimeout(
    ({ attempt, signal }) => {
      attempts = attempt
      if (attempt === 1) {
        return new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => reject(Object.assign(new Error('timed out'), { code: 'STRESS_TIMEOUT' })))
        })
      }
      return 'ok'
    },
    { timeoutMs: 20 }
  )
  assert.equal(attempts, 2)
  assert.equal(recovered.outcome, 'completed')
  assert.equal(recovered.result, 'ok')
})

test('dry-run writes results for M1 through M8 without launching', async () => {
  const out = mkdtempSync(join(tmpdir(), 'metis-stress-dry-'))
  try {
    const lines = []
    const code = await main(['--dry-run', '--out', out, '--port', '9461'], { freeBytes: 8 * GIBIBYTE, log: (line) => lines.push(line) })
    assert.equal(code, 4)
    assert.equal(lines.includes('DRY-RUN: NOT MEASURED'), true)
    const { readFileSync } = await import('node:fs')
    const report = JSON.parse(readFileSync(join(out, 'results.json'), 'utf8'))
    assert.equal(report.mode, 'dry-run')
    assert.equal(report.measured, false)
    assert.deepEqual(report.scenarios.map((scenario) => scenario.id), ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8'])
    assert.equal(report.scenarios.every((scenario) => scenario.status === 'not_measured'), true)
    assert.equal(JSON.stringify(report).includes('PASS'), false)
    assert.equal(report.scenarios.some((scenario) => scenario.status === 'pass'), false)
    assert.equal(countMeasuredPasses(report.scenarios), 0)
    const summary = readFileSync(join(out, 'SUMMARY.md'), 'utf8')
    assert.equal(summary.includes('Measured passes: 0'), true)
    assert.equal(summary.includes('| PASS |'), false)
    assert.equal(readFileSync(join(out, 'M1', 'screenshots', 'not-captured.txt'), 'utf8').includes('no CDP'), true)
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})

test('the CLI refuses a reserved port and a forbidden app path before launch', async () => {
  const logs = []
  const portCode = await main(['--dry-run', '--port', '9334'], { freeBytes: 8 * GIBIBYTE, log: (line) => logs.push(line) })
  assert.equal(portCode, 2)
  assert.match(logs.join('\n'), /9334/)
  const pathCode = await main(['--dry-run', '--app', '/Applications/Metis.app', '--out', join(tmpdir(), 'unused')], {
    freeBytes: 8 * GIBIBYTE,
    home: HOME,
    log: (line) => logs.push(line)
  })
  assert.equal(pathCode, 2)
  const diskCode = await main(['--dry-run', '--out', join(tmpdir(), 'unused-disk')], { freeBytes: 1024, log() {} })
  assert.equal(diskCode, 2)
})

test('a measured:false case cannot produce pass', () => {
  assert.notEqual(publishStatus({ measured: false, dryRun: true, evaluatorStatus: 'pass' }), 'pass')
  assert.equal(publishStatus({ measured: false, dryRun: true, evaluatorStatus: 'pass' }), 'not_measured')
  assert.equal(publishStatus({ measured: false, dryRun: false, evaluatorStatus: 'pass' }), 'not_measured')
  assert.equal(publishStatus({ measured: true, network: true, evaluatorStatus: 'fail' }), 'infra-error')
  assert.equal(publishStatus({ measured: true, blocked: true, evaluatorStatus: 'pass' }), 'blocked')
  assert.equal(publishStatus({ measured: true, shortSoak: true, evaluatorStatus: 'pass' }), 'M1-partial')
  assert.equal(publishStatus({ measured: true, substitute: true, evaluatorStatus: 'pass' }), 'SUBSTITUTE-PASS')
  assert.equal(publishStatus({ measured: true, substitute: true, evaluatorStatus: 'fail' }), 'SUBSTITUTE-FAIL')
  assert.equal(publishStatus({ measured: true, evaluatorStatus: 'pass' }), 'pass')
  assert.throws(() => assertNoUnmeasuredPass([{ id: 'M1', measured: false, status: 'pass' }]), /cannot be pass|unmeasured/)
  assert.equal(countMeasuredPasses([{ id: 'M1', measured: false, status: 'pass', m1Complete: false }]), 0)
  const summary = summaryMarkdown({
    mode: 'dry-run',
    sourceCommit: 'abc',
    head: 'abc',
    prerequisite: 'def',
    scenarios: [{ id: 'M1', status: 'pass', measured: false, metrics: {} }]
  })
  assert.equal(summary.includes('| PASS |'), false)
  assert.equal(summary.includes('not_measured'), true)
  assert.equal(summary.includes('Measured passes: 0'), true)
  const out = mkdtempSync(join(tmpdir(), 'metis-stress-refuse-'))
  try {
    assert.throws(
      () =>
        writeReport(out, {
          sourceCommit: 'abc',
          head: 'abc',
          prerequisite: 'def',
          packSha256: 'abc',
          mode: 'dry-run',
          app: {},
          scenarios: [{ id: 'M1', status: 'pass', measured: false, metrics: {}, reasons: [], timings: {} }]
        }),
      /unmeasured/
    )
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})

test('--cases runs one case and --short-soak is not M1-complete', async () => {
  const parsed = parseArgs(['--cases', 'M1', '--short-soak', '10m'])
  assert.deepEqual(parsed.cases, ['M1'])
  assert.equal(parsed.shortSoakMs, SHORT_SOAK_DEFAULT_MS)
  assert.equal(wallFor('M1', parsed), 10 * 60 * 1000)
  assert.ok(wallFor('M1', parsed) < CASES.M1.wallMs)
  assert.equal(parseArgs(['--short-soak']).shortSoakMs, 10 * 60 * 1000)
  const out = mkdtempSync(join(tmpdir(), 'metis-stress-short-'))
  try {
    const code = await main(['--dry-run', '--cases', 'M1', '--short-soak', '--out', out], { freeBytes: 8 * GIBIBYTE, log() {} })
    assert.equal(code, 4)
    const { readFileSync } = await import('node:fs')
    const report = JSON.parse(readFileSync(join(out, 'results.json'), 'utf8'))
    assert.deepEqual(report.scenarios.map((scenario) => scenario.id), ['M1'])
    assert.equal(report.scenarios[0].status, 'not_measured')
    assert.equal(report.scenarios[0].measured, false)
    assert.equal(report.scenarios[0].m1Complete, false)
    assert.equal(report.scenarios[0].status === 'pass', false)
    assert.equal(report.shortSoak.m1Complete, false)
    assert.equal(report.shortSoak.ms, 10 * 60 * 1000)
    const summary = readFileSync(join(out, 'SUMMARY.md'), 'utf8')
    assert.equal(summary.includes('not M1-complete') || summary.includes('M1-complete: no'), true)
    assert.equal(summary.includes('Measured passes: 0'), true)
    assert.equal(countMeasuredPasses(report.scenarios), 0)
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})

test('port, lsof, log, out dir, rss and stop guards', () => {
  assert.throws(() => assertPortFree([99], 9461), /already in use/)
  assert.throws(() => assertListenerOwned(9461, [50], [42]), /refusing to attach/)
  assert.doesNotThrow(() => assertListenerOwned(9461, [42], [42, 43]))
  assert.deepEqual(lsofNetworkArgs(42), ['-a', '-nP', '-i', '-p', '42'])
  assert.equal(scrubLogText('mail me at a@b.co token=secret sk-abcdefghij').includes('a@b.co'), false)
  assert.equal(buildChildEnv({ NODE_OPTIONS: '--require /tmp/x', PATH: '/usr/bin' }, { userData: '/tmp/u', tmp: '/tmp/t' }).NODE_OPTIONS, undefined)
  assert.throws(() => assertEvidenceDir('/Users/tony/Documents/out', { tmpRoot: '/tmp' }), /temp directory/)
  assert.equal(sumRss(1, [{ pid: 1, ppid: 0, rssBytes: 10 }, { pid: 2, ppid: 1, rssBytes: 5 }]).rssBytes, 15)
  const aligned = alignEnergy([{ tMs: 5000, cpuPercent: 9 }], [{ atMs: 0, cpuPercent: 50, energyImpact: 1 }, { atMs: 5000, cpuPercent: 1, energyImpact: 2 }])
  assert.equal(aligned[0].cpuPercent, 1)
  const signals = signalsForStop({
    snapshot: { pid: 7, command: '/tmp/Metis', fromHandle: true },
    lookup: () => null,
    trackedChildren: [{ pid: 8, command: 'helper' }],
    handleAlive: true
  })
  assert.equal(signals.some((step) => step.pid === 7), true)
  assert.equal(canDeleteProfile({ handleAlive: true, stopError: null }), false)
})

test('loop 3 gates native tools, redaction, env, symlinks, allow paths and NFD', () => {
  const source = readFileSync(new URL('./run.mjs', import.meta.url), 'utf8')
  assert.equal(/toolText\(\s*['"](?:leaks|footprint|sample)['"]/.test(source), false)
  const bearer = scrubLogText('note Bearer super-secret-token and a@b.co')
  assert.equal(bearer.includes('super-secret-token'), false)
  assert.equal(bearer.includes('a@b.co'), false)
  const leaks = scrubLogText('Process 9: 0 leaks for 0 total leaked bytes\nBearer another-token')
  assert.equal(leaks.includes('another-token'), false)
  const env = scrubEnv({
    PATH: '/bin',
    LANG: 'C',
    DYLD_INSERT_LIBRARIES: '/tmp/lib',
    ELECTRON_RUN_AS_NODE: '1',
    NODE_OPTIONS: '--require /tmp/x',
    FOO: 'bar'
  })
  assert.equal(env.PATH, '/bin')
  assert.equal(env.LANG, 'C')
  assert.equal(env.DYLD_INSERT_LIBRARIES, undefined)
  assert.equal(env.ELECTRON_RUN_AS_NODE, undefined)
  assert.equal(env.NODE_OPTIONS, undefined)
  assert.equal(env.FOO, undefined)
  const nfd = 'Me\u0301tis.app/Contents/MacOS/Me\u0301tis'
  assert.equal(isMetisAppCommand(nfd), true)
  assert.throws(() => assertOutAllow('relative/dir', { tmpRoot: tmpdir(), home: homedir() }), /absolute/)
  assert.throws(() => assertOutAllow('/usr', { tmpRoot: tmpdir(), home: homedir() }), /temp directory or the home/)
  const allowed = mkdtempSync(join(tmpdir(), 'metis-allow-'))
  assert.equal(assertOutAllow(allowed, { tmpRoot: tmpdir(), home: homedir() }), allowed)
  const link = join(tmpdir(), `metis-allow-link-${process.pid}`)
  symlinkSync(allowed, link)
  try {
    assert.throws(() => assertOutAllow(link, { tmpRoot: tmpdir(), home: homedir() }), /symlink/)
  } finally {
    rmSync(link, { force: true })
    rmSync(allowed, { recursive: true, force: true })
  }
  const calls = []
  sampleOwnedEndpoints([4, 5], (file, args) => {
    calls.push(args)
    const pid = args.at(-1)
    return `node ${pid} user 1u IPv4 TCP 127.0.0.1:1->127.0.0.1:2 (ESTABLISHED)\n`
  })
  assert.deepEqual(calls.map((args) => args.at(-1)), ['4', '5'])
  assert.equal(calls.every((args) => args[0] === '-a'), true)
  const out = mkdtempSync(join(tmpdir(), 'metis-symlink-'))
  const outside = mkdtempSync(join(tmpdir(), 'metis-outside-'))
  const secret = join(outside, 'secret')
  writeFileSync(secret, 'Bearer keep-me\n')
  mkdirSync(join(out, 'M1'))
  symlinkSync(secret, join(out, 'M1', 'leaks'))
  assert.throws(() => assertNoSymlinkAncestors(join(out, 'M1', 'leaks')), /symlink/)
  assert.equal(readFileSync(secret, 'utf8').includes('keep-me'), true)
  rmSync(out, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
})

test('L-1 redacts Cookie headers', () => {
  const text = scrubLogText('Cookie: session=cookie-secret-value; theme=dark')
  assert.equal(text.includes('cookie-secret-value'), false)
  assert.match(text, /Cookie: \[redacted\]/)
})

test('L-1 redacts Set-Cookie headers', () => {
  const text = scrubLogText('Set-Cookie: id=set-cookie-secret; HttpOnly')
  assert.equal(text.includes('set-cookie-secret'), false)
})

test('L-1 redacts JSON token fields', () => {
  const text = scrubLogText('{"token":"json-token-secret","access_token":"json-access-secret","refresh_token":"json-refresh-secret"}')
  assert.equal(text.includes('json-token-secret'), false)
  assert.equal(text.includes('json-access-secret'), false)
  assert.equal(text.includes('json-refresh-secret'), false)
})

test('L-1 redacts Authorization Basic', () => {
  const text = scrubLogText('Authorization: Basic basic-secret-value')
  assert.equal(text.includes('basic-secret-value'), false)
})

test('L-1 redacts JWT shapes', () => {
  const text = scrubLogText('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.jwt-signature-secret')
  assert.equal(text.includes('jwt-signature-secret'), false)
  assert.match(text, /\[redacted-jwt\]/)
})

test('L-1 redacts AWS AKIA keys', () => {
  const text = scrubLogText('key AKIAIOSFODNN7EXAMPLE in the log')
  assert.equal(text.includes('AKIAIOSFODNN7EXAMPLE'), false)
})

test('L-1 redacts console error text', () => {
  const text = scrubLogText('console.error(\'console-error-secret\')\n[error] console-bracket-secret')
  assert.equal(text.includes('console-error-secret'), false)
  assert.equal(text.includes('console-bracket-secret'), false)
})

test('H-1 a symlinked TMPDIR ancestor is resolved once and a symlink below it is refused', () => {
  const real = mkdtempSync(join(tmpdir(), 'metis-real-'))
  const linkParent = mkdtempSync(join(tmpdir(), 'metis-link-'))
  const varLink = join(linkParent, 'var')
  symlinkSync(real, varLink)
  const created = prepareEvidenceDir(join(varLink, 'run-out'))
  try {
    assert.equal(created.startsWith(real), true)
    assert.equal(lstatSync(created).isSymbolicLink(), false)
    writeText(join(created, 'note.txt'), 'evidence write')
    assert.equal(readFileSync(join(created, 'note.txt'), 'utf8').includes('evidence write'), true)
    const planted = join(created, 'planted')
    symlinkSync(real, planted)
    assert.throws(() => assertNoSymlinkAncestors(join(planted, 'leaks')), /symlink/)
    assert.throws(() => writeText(join(planted, 'leaks'), 'nope'), /symlink/)
  } finally {
    setEvidenceRoot(null)
    rmSync(real, { recursive: true, force: true })
    rmSync(linkParent, { recursive: true, force: true })
  }
})
