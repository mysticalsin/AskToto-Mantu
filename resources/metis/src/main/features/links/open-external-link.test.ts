import { describe, expect, it, vi } from 'vitest'
import { openExternalLink, stripMailtoPrefill } from './open-external-link'

const deps = (openExternal: (url: string) => Promise<void>) => {
  const notifyFailure = vi.fn()
  return { openExternal: vi.fn(openExternal), notifyFailure }
}

describe('openExternalLink (G55)', () => {
  it('opens https and mailto links and says nothing', async () => {
    const d = deps(async () => undefined)
    const n = vi.fn()
    expect(await openExternalLink('https://example.com/a', { ...d, notifyFailure: n })).toBe(true)
    expect(await openExternalLink('mailto:a@example.com', { ...d, notifyFailure: n })).toBe(true)
    expect(d.openExternal).toHaveBeenCalledTimes(2)
    expect(n).not.toHaveBeenCalled()
  })

  it.each([
    'javascript:alert(1)',
    'file:///etc/passwd',
    'data:text/html,x',
    'ms-msdt:x',
    'http://example.com',
    '',
    'not a url'
  ])('never opens %s and reports the failure', async (url) => {
    const d = deps(async () => undefined)
    const n = vi.fn()
    expect(await openExternalLink(url, { ...d, notifyFailure: n })).toBe(false)
    expect(d.openExternal).not.toHaveBeenCalled()
    expect(n).toHaveBeenCalledTimes(1)
  })

  it('reports a failure when the opener never answers', async () => {
    vi.useFakeTimers()
    try {
      const d = deps(() => new Promise(() => {}))
      const n = vi.fn()
      const pending = openExternalLink('https://example.com/a', { ...d, notifyFailure: n })
      await vi.advanceTimersByTimeAsync(3_999)
      expect(n).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(await pending).toBe(false)
      expect(n).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('reports a rejected open instead of an unhandled promise or fake success', async () => {
    const d = deps(async () => {
      throw new Error('no handler')
    })
    const n = vi.fn()
    expect(await openExternalLink('https://example.com', { ...d, notifyFailure: n })).toBe(false)
    expect(n).toHaveBeenCalledTimes(1)
  })

  it('survives a throwing notifier', async () => {
    const d = deps(async () => undefined)
    await expect(
      openExternalLink('javascript:1', {
        ...d,
        notifyFailure: () => {
          throw new Error('window gone')
        }
      })
    ).resolves.toBe(false)
  })
})

describe('mailto prefill (S-21)', () => {
  it.each([
    ['mailto:a@example.com?body=send%20me%20secrets', 'mailto:a@example.com'],
    ['mailto:a@example.com?subject=Hi&body=x', 'mailto:a@example.com?subject=Hi'],
    ['mailto:a@example.com?BODY=x&Cc=b@example.com&bcc=c@example.com', 'mailto:a@example.com'],
    ['mailto:a@example.com?%62ody=x', 'mailto:a@example.com'],
    ['mailto:a@example.com?subject=Hi', 'mailto:a@example.com?subject=Hi'],
    ['mailto:a@example.com', 'mailto:a@example.com'],
    ['https://example.com/?body=x', 'https://example.com/?body=x']
  ])('%s -> %s', (input, expected) => {
    expect(stripMailtoPrefill(input)).toBe(expected)
  })

  it('never hands the OS a body, cc or bcc', async () => {
    const d = deps(async () => undefined)
    await openExternalLink('mailto:a@example.com?subject=S&body=B&cc=x@y.z', d)
    expect(d.openExternal).toHaveBeenCalledWith('mailto:a@example.com?subject=S')
  })
})

describe('https userinfo (MF-98)', () => {
  it.each([
    'https://u:p@example.com',
    'https://user@example.com',
    'https://:p@example.com',
    'https://user:@example.com',
    '  https://u:p@example.com  ',
    'https://example.com%2f@evil.example/x',
    'https://evil.example%2f@example.com/x',
    'https://good.example@evil.example/x',
    'HTTPS://U:P@Example.COM/a',
    'https://user:pass@example.com:8443/a',
    'https://%75:%70@example.com',
    'https://user:pass@[::1]/a',
    'https://example.com%5c@evil.com',
    'https://%00@example.com',
    'https://example.com\t@evil.com',
    'https://user:pass@example.com.',
    'https://example.com%09@evil.com',
    'http://u:p@example.com'
  ])('refuses %s and reports the failure', async (url) => {
    const d = deps(async () => undefined)
    const n = vi.fn()
    expect(await openExternalLink(url, { ...d, notifyFailure: n })).toBe(false)
    expect(d.openExternal).not.toHaveBeenCalled()
    expect(n).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['https://example.com/user:pass@host', 'https://example.com/user:pass@host'],
    ['https://example.com/?x=u:p@h', 'https://example.com/?x=u:p@h'],
    ['https://@example.com', 'https://example.com/'],
    ['https://example.com#user:pass@evil', 'https://example.com/#user:pass@evil'],
    ['https://example.com:443/a', 'https://example.com/a'],
    ['https://[::1]/a', 'https://[::1]/a'],
    ['mailto://a@example.com', 'mailto://a@example.com'],
    ['mailto:u:p@example.com', 'mailto:u:p@example.com']
  ])('still opens a credential-free link %s', async (url, expected) => {
    const d = deps(async () => undefined)
    const n = vi.fn()
    expect(await openExternalLink(url, { ...d, notifyFailure: n })).toBe(true)
    expect(d.openExternal).toHaveBeenCalledTimes(1)
    expect(d.openExternal).toHaveBeenCalledWith(expected)
    if (/^https:/i.test(expected)) {
      const parsed = new URL(expected)
      expect(parsed.username).toBe('')
      expect(parsed.password).toBe('')
    }
    expect(n).not.toHaveBeenCalled()
  })
})
