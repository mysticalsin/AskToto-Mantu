import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { describeStartup, probeProfile, recordStartupReason, STARTUP_REASON_FILE } from './startup-reason'

const dirs: string[] = []
const scratch = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'metis-reason-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

describe('startup reason (WIN-LONGPATH)', () => {
  it('describes a refusal with the path length and probe codes, never the path', async () => {
    const userData = join('x'.repeat(40), 'secret-profile-name')
    const reason = await describeStartup('single_instance_lock_denied', userData, 'win32', async () => ({
      mkdir: 'ok',
      write: 'ENOENT'
    }))
    expect(reason).toEqual({
      code: 'single_instance_lock_denied',
      platform: 'win32',
      userDataLength: userData.length,
      probe: { mkdir: 'ok', write: 'ENOENT' }
    })
    expect(JSON.stringify(reason)).not.toContain('secret-profile-name')
  })

  it('skips the probe for an unsupported OS and when the probe throws', async () => {
    const probe = vi.fn()
    expect((await describeStartup('unsupported_os', '/p', 'darwin', probe)).probe).toBeNull()
    expect(probe).not.toHaveBeenCalled()
    const broken = await describeStartup('single_instance_lock_denied', '/p', 'win32', async () => {
      throw new Error('x')
    })
    expect(broken.probe).toBeNull()
  })

  it('probes a writable profile as ok and an unusable one by error code', async () => {
    const dir = await scratch()
    expect(await probeProfile(join(dir, 'a', 'b'))).toEqual({ mkdir: 'ok', write: 'ok' })
    const blocker = join(dir, 'file')
    await (await import('node:fs/promises')).writeFile(blocker, '')
    const probe = await probeProfile(join(blocker, 'child'))
    expect(probe.mkdir).toMatch(/^[A-Z0-9_]+$/)
    expect(probe.mkdir).not.toBe('ok')
    expect(probe.write).toBe('skipped')
  })

  it('writes one stderr line and one tmp file holding only codes, and never throws', async () => {
    const dir = await scratch()
    const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    await recordStartupReason(
      {
        code: 'single_instance_lock_denied',
        platform: 'win32',
        userDataLength: 315,
        probe: { mkdir: 'ok', write: 'ok' }
      },
      dir
    )
    const saved = JSON.parse(await readFile(join(dir, STARTUP_REASON_FILE), 'utf8'))
    expect(saved).toMatchObject({ code: 'single_instance_lock_denied', userDataLength: 315 })
    expect(Object.keys(saved).sort()).toEqual(['at', 'code', 'pid', 'platform', 'probe', 'userDataLength'])
    expect(String(write.mock.calls[0][0])).toContain('[metis-startup]')
    await expect(
      recordStartupReason(
        { code: 'unsupported_os', platform: 'win32', userDataLength: null, probe: null },
        join(dir, 'missing', 'dir')
      )
    ).resolves.toBeUndefined()
  })
})
