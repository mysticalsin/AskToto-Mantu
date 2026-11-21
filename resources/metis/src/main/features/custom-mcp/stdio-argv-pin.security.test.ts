import { describe, expect, it, vi } from 'vitest'
import { readCustomMcpPolicy } from './policy'
import { createStdioLauncher } from './stdio-launch'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  shell: { openPath: vi.fn() }
}))

const HASH = 'a'.repeat(64)
const PATH = '/opt/srv/curl'

function policy(servers: unknown) {
  return readCustomMcpPolicy(
    JSON.stringify({
      customMcp: {
        allowStdio: true,
        stdioExecutables: [{ path: PATH, sha256: HASH }],
        servers
      }
    }),
    null,
    false,
    'linux'
  )
}

const launcher = createStdioLauncher({
  platform: 'linux',
  realpath: (p) => p,
  hashFile: async () => HASH,
  baseEnv: { HOME: '/home/synthetic' }
})

describe('METIS-06 stdio argv pin', () => {
  it('refuses a hash-pinned non-interpreter when servers is null unless a server entry repeats the args', async () => {
    const open = await launcher.verify(
      { kind: 'stdio', executable: PATH, args: ['--help'], env: {} },
      policy(null)
    )
    expect(open).toMatchObject({ ok: false, reason: 'not_pinned' })

    const pinned = await launcher.verify(
      { kind: 'stdio', executable: PATH, args: ['--help'], env: {} },
      policy([{ command: { path: PATH, sha256: HASH, args: ['--help'] } }])
    )
    expect(pinned).toMatchObject({ ok: true, args: ['--help'] })

    const drifted = await launcher.verify(
      { kind: 'stdio', executable: PATH, args: ['--help', '--extra'], env: {} },
      policy([{ command: { path: PATH, sha256: HASH, args: ['--help'] } }])
    )
    expect(drifted).toMatchObject({ ok: false, reason: 'not_pinned' })
  })
})
