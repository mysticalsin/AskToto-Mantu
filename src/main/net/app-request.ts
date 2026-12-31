/**
 * The app's own requests through Chromium's network. They never touch the cookie store: cookies are kept encrypted, so
 * on a Mac the first use of that store opens a login keychain entry, and after an update macOS may ask for the login
 * password. Métis needs no cookies.
 */
import { net, type ClientRequest, type ClientRequestConstructorOptions } from 'electron'

export function appFetch(
  input: Parameters<typeof net.fetch>[0],
  init?: Parameters<typeof net.fetch>[1]
): ReturnType<typeof net.fetch> {
  return net.fetch(input, { ...init, credentials: 'omit' })
}

export function appRequest(options: string | ClientRequestConstructorOptions): ClientRequest {
  const given = typeof options === 'string' ? { url: options } : options
  return net.request({ ...given, credentials: 'omit' })
}
