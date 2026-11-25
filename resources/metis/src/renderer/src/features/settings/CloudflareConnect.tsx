import { useCallback, useState } from 'react'
import type { PublicSettings } from '@shared/ipc'
import { cloudflareConnectMessage } from '../../lib/open-outcome-copy'

/** The Cloudflare tile and "Log in to Cloudflare" share one connect: switch the provider, ask main to open the
 *  browser sign-in, and keep what main said when it refused so the card can show it. */
export function useCloudflareConnect(
  patch: (p: Partial<PublicSettings>) => void
): [connect: () => void, error: string | null] {
  const [error, setError] = useState<string | null>(null)
  const connect = useCallback((): void => {
    setError(null)
    void patch({ provider: 'cloudflare' })
    void window.toto.cloudflareConnect().then(
      (r) => setError(cloudflareConnectMessage(r)),
      () => setError(cloudflareConnectMessage(null))
    )
  }, [patch])
  return [connect, error]
}

export function CloudflareConnectError({ message }: { message: string | null }): JSX.Element | null {
  if (!message) return null
  return (
    <p role="alert" className="mt-2 text-[11px] leading-snug text-[color:var(--color-danger)]">
      {message}
    </p>
  )
}
