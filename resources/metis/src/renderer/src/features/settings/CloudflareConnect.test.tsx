/**
 * Cloudflare tile and "Log in to Cloudflare": the provider switches at once, but a refused connect (no Operator URL,
 * main error) must show up beside the button instead of leaving a dead click.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountComponent, textOf } from '../../test-helpers/hook-runtime'
import { CloudflareConnectError, useCloudflareConnect } from './CloudflareConnect'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const connect = vi.fn()
const patch = vi.fn()

function Harness(): JSX.Element {
  const [onConnect, error] = useCloudflareConnect(patch)
  return (
    <div>
      <button onClick={onConnect}>go</button>
      {CloudflareConnectError({ message: error })}
    </div>
  )
}

beforeEach(() => {
  connect.mockReset()
  patch.mockReset()
  vi.stubGlobal('window', { toto: { cloudflareConnect: connect } })
})
afterEach(() => vi.unstubAllGlobals())

describe('useCloudflareConnect', () => {
  it('shows the refusal from main and still switches the provider', async () => {
    connect.mockResolvedValue({ ok: false, error: 'Operator URL is not set.' })
    const m = mountComponent(Harness, {})
    m.one((e) => e.type === 'button', 'button').props.onClick()
    await m.settle()
    expect(connect).toHaveBeenCalledTimes(1)
    expect(patch).toHaveBeenCalledWith({ provider: 'cloudflare' })
    expect(textOf(m.tree())).toContain('Operator URL is not set.')
  })

  it('shows a retry line when the call itself rejects', async () => {
    connect.mockRejectedValue(new Error('boom'))
    const m = mountComponent(Harness, {})
    m.one((e) => e.type === 'button', 'button').props.onClick()
    await m.settle()
    expect(connect).toHaveBeenCalledTimes(1)
    expect(textOf(m.tree())).toMatch(/try again/i)
  })

  it('shows nothing after a successful open', async () => {
    connect.mockResolvedValue({ ok: true, href: 'https://example.invalid/connect' })
    const m = mountComponent(Harness, {})
    m.one((e) => e.type === 'button', 'button').props.onClick()
    await m.settle()
    expect(connect).toHaveBeenCalledTimes(1)
    expect(textOf(m.tree())).toBe('go')
  })
})
