import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const appDir = resolve(__dirname, '../native-app')

describe('MQA-390 native audio tap isolation', () => {
  it('routes both production taps through the off-actor forwarder', () => {
    const capture = readFileSync(join(appDir, 'App/AudioCapture.swift'), 'utf8')
    expect(capture.match(/installTap\(/g)).toHaveLength(2)
    expect(capture.match(/block: AudioTapForwarder\.makeBlock\(accept:/g)).toHaveLength(2)
  })

  it.skipIf(process.platform !== 'darwin')('runs the tap callback off MainActor in debug and optimized builds', () => {
    const dir = mkdtempSync(join(tmpdir(), 'metis-native-tap-'))
    try {
      for (const optimized of [false, true]) {
        const output = join(dir, optimized ? 'tap-release' : 'tap-debug')
        execFileSync('swiftc', [
          ...(optimized ? ['-O'] : []),
          '-parse-as-library', '-swift-version', '6', '-strict-concurrency=complete',
          join(appDir, 'App/AudioTapForwarder.swift'),
          join(appDir, 'Tests/AudioTapForwarderHarness.swift'),
          '-o', output
        ], { stdio: 'pipe', timeout: 30_000 })
        const result = execFileSync(output, { encoding: 'utf8', timeout: 10_000 })
        expect(result).toContain('off MainActor without an isolation trap')
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 90_000)
})
