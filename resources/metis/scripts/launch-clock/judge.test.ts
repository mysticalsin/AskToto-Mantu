import { describe, expect, it, vi } from 'vitest'
import {
  LAUNCH_BUDGET_MS,
  cliFromSample,
  judgeLaunchSample,
  judgeLaunchSeries,
  launchClockPlatform,
  measurePackagedLike,
  parseLoadavg,
  readyOffsetMs,
  refuseMeasuredApp,
  sampleFromArtifacts,
  sampleFromLaunchFastRun,
  windowOffsetMs
} from './judge'
import { replayText } from './measure'

const quiet = { load5: 4, windowMs: 1454, readyMs: 1671 }

describe('launch clock', () => {
  it('passes a quiet packaged sample inside 2 s and fails the next millisecond', () => {
    expect(LAUNCH_BUDGET_MS).toBe(2000)
    expect(judgeLaunchSample(quiet)).toEqual({
      verdict: 'pass',
      reason: 'first window and ready within 2 s'
    })
    expect(judgeLaunchSample({ ...quiet, windowMs: 2000, readyMs: 2000 }).verdict).toBe('pass')
    expect(judgeLaunchSample({ ...quiet, windowMs: 2000.1 }).reason).toBe('first window over 2 s')
    expect(judgeLaunchSample({ ...quiet, readyMs: 2000.1 }).reason).toBe('ready over 2 s')
  })

  it('skips when load5 is over 20 and fails closed when the clock or the load is unreadable', () => {
    expect(judgeLaunchSample({ ...quiet, load5: 20 }).verdict).toBe('pass')
    expect(judgeLaunchSample({ ...quiet, load5: 20.1, windowMs: 9000 }).verdict).toBe('skip')
    expect(judgeLaunchSample({ ...quiet, load5: 20.1 }).reason).toContain('load5')
    expect(judgeLaunchSample({ ...quiet, load5: null }).reason).toBe('load unread')
    expect(judgeLaunchSample({ ...quiet, load5: Number.NaN }).verdict).toBe('fail')
    expect(judgeLaunchSample({ ...quiet, windowMs: null }).reason).toBe('first window unread')
    expect(judgeLaunchSample({ ...quiet, readyMs: -1 }).reason).toBe('ready unread')
    expect(judgeLaunchSample({ ...quiet, windowMs: Number.POSITIVE_INFINITY }).verdict).toBe('fail')
  })

  it('discards hot runs, fails a kept run over 2 s, and does not pass an empty series', () => {
    const hot = { load5: 21, windowMs: 9000, readyMs: 9000 }
    const slow = { load5: 3, windowMs: 1400, readyMs: 2100 }
    expect(judgeLaunchSeries([])).toMatchObject({ verdict: 'skip', kept: 0, discarded: 0 })
    expect(judgeLaunchSeries([hot, hot])).toMatchObject({ verdict: 'skip', kept: 0, discarded: 2 })
    expect(judgeLaunchSeries([hot, quiet, slow]).verdict).toBe('fail')
    expect(judgeLaunchSeries([hot, quiet, { ...quiet, windowMs: 1500 }])).toMatchObject({
      verdict: 'pass',
      kept: 2,
      discarded: 1
    })
    expect(judgeLaunchSeries([{ load5: null, windowMs: 1, readyMs: 1 }]).verdict).toBe('fail')
  })

  it('reads the macOS load line and the renderer-ready audit offset', () => {
    expect(parseLoadavg('{ 1.5 17.2 9 }')).toEqual({ load1: 1.5, load5: 17.2, load15: 9 })
    expect(parseLoadavg('')).toBeNull()
    expect(parseLoadavg('1.5 17.2')).toBeNull()
    expect(parseLoadavg('not a load')).toBeNull()
    const audit = [
      'noise',
      '{"event":"other","ts":5000}',
      'prefix {"event":"app.renderer.ready","ts":3000}',
      '{"event":"app.renderer.ready","ts":99999}'
    ].join('\n')
    expect(readyOffsetMs(audit, 1000)).toBe(2000)
    const iso = '{"event":"app.renderer.ready","ts":"1970-01-01T00:00:03.000Z"}'
    expect(readyOffsetMs(iso, 1000)).toBe(2000)
    expect(readyOffsetMs(`{"event":"app.renderer.ready","ts":"soon"}\n${iso}`, 1000)).toBe(2000)
    expect(readyOffsetMs('{"event":"app.renderer.ready"}', 1000)).toBeNull()
    expect(readyOffsetMs('{"event":"app.renderer.ready","ts":"soon"}', 1000)).toBeNull()
    expect(readyOffsetMs('{"event":"app.renderer.ready","ts":500}', 1000)).toBeNull()
    expect(readyOffsetMs('{', 1000)).toBeNull()
    expect(windowOffsetMs('0 0 1800 1169 2454', 1000)).toBe(1454)
    expect(windowOffsetMs('', 1000)).toBeNull()
    expect(windowOffsetMs('0 0 1 1', 1000)).toBeNull()
    expect(windowOffsetMs('0 0 1 1 nope', 1000)).toBeNull()
    expect(windowOffsetMs('0 0 1 1 500', 1000)).toBeNull()
    const sample = sampleFromArtifacts({
      loadText: '{ 1.5 4 9 }',
      pollLine: '0 0 1800 1169 2454',
      auditText: iso,
      processStartMs: 1000
    })
    expect(judgeLaunchSample(sample).verdict).toBe('pass')
    const slow = sampleFromArtifacts({
      loadText: '{ 1 4 9 }',
      pollLine: '0 0 10 10 4001',
      auditText: iso,
      processStartMs: 1000
    })
    expect(judgeLaunchSample(slow).reason).toBe('first window over 2 s')
    expect(
      judgeLaunchSample(
        sampleFromArtifacts({ loadText: '', pollLine: '0 0 10 10 1100', auditText: iso, processStartMs: 1000 })
      ).reason
    ).toBe('load unread')
  })

  it('refuses the owner demo app and a real-identity bundle before any clock read', () => {
    expect(refuseMeasuredApp('')).toBe('missing app')
    expect(refuseMeasuredApp('/Users/someone/Applications/Metis QA.app')).toBe('owner demo app')
    expect(refuseMeasuredApp('C:\\Users\\someone\\Applications\\Metis QA.app')).toBe('owner demo app')
    expect(refuseMeasuredApp('/tmp/Metis QA.app --remote-debugging-port=9334')).toBe('demo port 9334')
    expect(refuseMeasuredApp('/tmp/com.mantu.asktoto/Metis.app')).toBe('real identity app')
    expect(refuseMeasuredApp('/tmp/qa/Metis QA.app')).toBeNull()
  })

  it('measures a packaged-like build only on a quiet Mac and never launches when it skips', () => {
    const readClock = vi.fn(() => ({ windowMs: 1454, readyMs: 1671 }))
    const exists = (path: string) => path.endsWith('/out/main/index.js')
    const app = '/tmp/packaged-like/out/main/index.js'
    expect(launchClockPlatform('win32')?.reason).toContain('Windows')
    expect(launchClockPlatform('linux')?.verdict).toBe('skip')
    expect(launchClockPlatform('darwin')).toBeNull()
    const hot = measurePackagedLike({
      appPath: app,
      load5: 25,
      platform: 'darwin',
      exists,
      readClock
    })
    expect(hot.verdict).toBe('skip')
    expect(readClock).not.toHaveBeenCalled()
    const demo = measurePackagedLike({
      appPath: '/Users/someone/Applications/Metis QA.app',
      load5: 1,
      platform: 'darwin',
      exists,
      readClock
    })
    expect(demo.reason).toBe('owner demo app')
    expect(readClock).not.toHaveBeenCalled()
    const missing = measurePackagedLike({
      appPath: '/tmp/empty',
      load5: 1,
      platform: 'darwin',
      exists: () => false,
      readClock
    })
    expect(missing.reason).toBe('not a packaged-like build')
    const windows = measurePackagedLike({
      appPath: app,
      load5: 1,
      platform: 'win32',
      exists,
      readClock
    })
    expect(windows.verdict).toBe('skip')
    expect(readClock).not.toHaveBeenCalled()
    const pass = measurePackagedLike({
      appPath: app,
      load5: 2,
      platform: 'darwin',
      exists,
      readClock
    })
    expect(pass.verdict).toBe('pass')
    expect(readClock).toHaveBeenCalledOnce()
    expect(cliFromSample({ ...quiet, readyMs: 2500 }).code).toBe(1)
    expect(cliFromSample(quiet).code).toBe(0)
    expect(cliFromSample({ ...quiet, load5: 30 }).code).toBe(0)
    expect(replayText('{')).toEqual({ code: 1, line: 'fail: sample unread' })
    expect(replayText('[]').code).toBe(1)
    expect(replayText('{"load5":1,"windowMs":100,"readyMs":100}')).toEqual({
      code: 0,
      line: 'pass: first window and ready within 2 s'
    })
  })

  it('judges a launch-fast run that stores load on loadStart.load5', () => {
    const a11 = { windowMs: 2641, readyMs: 2886, loadStart: { load5: 17.15 } }
    const a22 = { windowMs: 1821, readyMs: 2131, loadStart: { load5: 17.52 } }
    const a51 = { windowMs: 1452, readyMs: 1594, loadStart: { load5: 17.4 } }
    const hot = { windowMs: 9000, readyMs: 9000, loadStart: { load5: 20.1 } }
    const unread = { windowMs: 100, readyMs: 100 }
    const siblings = { windowMs: 2641, readyMs: 2886, loadStart: { load1: 99, load5: 17.15, load15: 40 } }
    expect(replayText(JSON.stringify(a11))).toEqual({ code: 1, line: 'fail: first window over 2 s' })
    expect(replayText(JSON.stringify(siblings)).line).toBe('fail: first window over 2 s')
    expect(replayText(JSON.stringify(a22))).toEqual({ code: 1, line: 'fail: ready over 2 s' })
    const passed = replayText(JSON.stringify(a51))
    expect(passed.code).toBe(0)
    expect(passed.line.startsWith('pass:')).toBe(true)
    const skipped = replayText(JSON.stringify(hot))
    expect(skipped.code).toBe(0)
    expect(skipped.line.startsWith('skip:')).toBe(true)
    expect(skipped.line.includes('over 2 s')).toBe(false)
    expect(replayText(JSON.stringify(unread))).toEqual({ code: 1, line: 'fail: load unread' })
  })

  it('lets a finite loadStart.load5 win over a contradictory top-level load5', () => {
    const nestedBeatsHot = { windowMs: 2641, readyMs: 100, load5: 99, loadStart: { load5: 17.15 } }
    expect(replayText(JSON.stringify(nestedBeatsHot)).line).toBe('fail: first window over 2 s')
    const nestedHot = { windowMs: 100, readyMs: 100, load5: 1, loadStart: { load5: 25 } }
    expect(replayText(JSON.stringify(nestedHot)).line.startsWith('skip:')).toBe(true)
    const zeroQuiet = { windowMs: 100, readyMs: 100, load5: 50, loadStart: { load5: 0 } }
    expect(replayText(JSON.stringify(zeroQuiet)).line).toBe('pass: first window and ready within 2 s')
    const badWindow = { windowMs: 'soon', readyMs: 100, loadStart: { load5: 1 } }
    expect(replayText(JSON.stringify(badWindow)).line).toBe('fail: first window unread')
    const badReady = { windowMs: 100, readyMs: 'soon', loadStart: { load5: 1 } }
    expect(replayText(JSON.stringify(badReady)).line).toBe('fail: ready unread')
    const negative = { windowMs: -1, readyMs: 100, loadStart: { load5: 1 } }
    expect(replayText(JSON.stringify(negative)).line).toBe('fail: first window unread')
    const at20 = { windowMs: 2000, readyMs: 2000, loadStart: { load5: 20 } }
    expect(replayText(JSON.stringify(at20)).line).toBe('pass: first window and ready within 2 s')
    expect(replayText('null').line).toBe('fail: sample unread')
    expect(replayText('true').line).toBe('fail: sample unread')
    expect(replayText('0').line).toBe('fail: sample unread')
    expect(replayText('"row"').line).toBe('fail: sample unread')
    expect(replayText('').line).toBe('fail: sample unread')
  })

  it('maps loadStart.load5 onto a launch sample and ignores non-finite clocks', () => {
    const a11 = { windowMs: 2641, readyMs: 2886, loadStart: { load5: 17.15 } }
    expect(sampleFromLaunchFastRun(a11)).toEqual({ load5: 17.15, windowMs: 2641, readyMs: 2886 })
    expect(judgeLaunchSample(sampleFromLaunchFastRun(a11)).reason).toBe('first window over 2 s')
    const a22 = { windowMs: 1821, readyMs: 2131, loadStart: { load5: 17.52 } }
    expect(judgeLaunchSample(sampleFromLaunchFastRun(a22)).reason).toBe('ready over 2 s')
    const a51 = { windowMs: 1452, readyMs: 1594, loadStart: { load5: 17.4 } }
    expect(judgeLaunchSample(sampleFromLaunchFastRun(a51)).verdict).toBe('pass')
    const hot = { windowMs: 9000, readyMs: 9000, loadStart: { load5: 20.1 } }
    expect(judgeLaunchSample(sampleFromLaunchFastRun(hot)).verdict).toBe('skip')
    expect(judgeLaunchSample(sampleFromLaunchFastRun({ windowMs: 100, readyMs: 100 })).reason).toBe('load unread')
    const fallback = { windowMs: 80, readyMs: 90, load5: 4, loadStart: { load5: '17' } }
    expect(sampleFromLaunchFastRun(fallback)).toEqual({ load5: 4, windowMs: 80, readyMs: 90 })
    const nanNested = { windowMs: 80, readyMs: 90, load5: 3, loadStart: { load5: Number.NaN } }
    expect(sampleFromLaunchFastRun(nanNested).load5).toBe(3)
    const infLoad = { windowMs: 80, readyMs: 90, load5: 2, loadStart: { load5: Number.POSITIVE_INFINITY } }
    expect(sampleFromLaunchFastRun(infLoad).load5).toBe(2)
    const infWindow = { windowMs: Number.POSITIVE_INFINITY, readyMs: 90, load5: 2 }
    expect(sampleFromLaunchFastRun(infWindow)).toEqual({ load5: 2, windowMs: null, readyMs: 90 })
    expect(sampleFromLaunchFastRun(null)).toEqual({ load5: null, windowMs: null, readyMs: null })
    expect(sampleFromLaunchFastRun([])).toEqual({ load5: null, windowMs: null, readyMs: null })
    expect(sampleFromLaunchFastRun('row')).toEqual({ load5: null, windowMs: null, readyMs: null })
    expect(sampleFromLaunchFastRun(0)).toEqual({ load5: null, windowMs: null, readyMs: null })
    expect(sampleFromLaunchFastRun({ windowMs: 10, readyMs: 11, loadStart: null }).load5).toBeNull()
    expect(sampleFromLaunchFastRun({ windowMs: 10, readyMs: 11, load5: 5, loadStart: {} }).load5).toBe(5)
    const listed = { windowMs: 10, readyMs: 11, load5: 2, loadStart: [9] }
    expect(sampleFromLaunchFastRun(listed).load5).toBe(2)
  })
})
