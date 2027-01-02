/**
 * Proxy settings for the programs Métis starts (CLI assistants, the package install). A program started by the app
 * does not read the operating system's proxy or PAC file, so it is told, per host, through the usual variables.
 * Answers are kept here and refreshed by install-proxy.ts, so a spawn never waits on a PAC file and a proxy that
 * changes while the app runs reaches the next program. Electron-free, so any spawn site can import it.
 * Proxy URLs can carry credentials: they go in the child's environment only, never in arguments or logs.
 */
import { parseElectronProxy, PROXY_ENV_VARS, type ProxyEnv } from './proxy-url'

/** The host each started program contacts. */
export const CHILD_PROXY_ORIGINS = {
  'claude-cli': 'https://api.anthropic.com',
  'codex-cli': 'https://chatgpt.com',
  'gemini-cli': 'https://cloudcode-pa.googleapis.com',
  npm: 'https://registry.npmjs.org'
} as const
export type ChildProxyTarget = keyof typeof CHILD_PROXY_ORIGINS

/** Extra certificate authorities the user already named for command line tools. */
const CA_ENV_VARS = ['NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR'] as const
const LOOPBACK = ['localhost', '127.0.0.1', '::1']

const systemProxies = new Map<string, string>()
const listeners = new Set<() => void>()

/** Told when the system proxy of any started program changed, so a program kept running can be replaced. */
export function onChildProxyChange(listener: () => void): void {
  listeners.add(listener)
}

/** Asks the system again for every host. A failed question keeps the last answer. */
export async function refreshChildProxies(resolve: (url: string) => Promise<string | null>): Promise<void> {
  let changed = false
  await Promise.all(
    Object.values(CHILD_PROXY_ORIGINS).map(async (origin) => {
      const answer = await resolve(origin).catch(() => null)
      if (answer === null) return
      const proxy = parseElectronProxy(answer)
      if ((systemProxies.get(origin) ?? null) === proxy) return
      if (proxy) systemProxies.set(origin, proxy)
      else systemProxies.delete(origin)
      changed = true
    })
  )
  if (changed) for (const listener of listeners) listener()
}

/**
 * The variables to add for a child that contacts `target`. The environment's own proxy wins over the system's.
 * Empty on a machine with neither, so such a machine behaves as before.
 */
export function childProxyEnv(
  target: ChildProxyTarget,
  base: ProxyEnv = process.env,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  const out: Record<string, string> = {}
  const read = (name: string): string | undefined => {
    if (platform !== 'win32') return base[name]
    const key = Object.keys(base).find((k) => k.toUpperCase() === name.toUpperCase())
    return key === undefined ? undefined : base[key]
  }
  // Windows reads variable names without case, so one spelling is enough there.
  const copy = (name: string): void => {
    const value = read(name)
    if (value) out[platform === 'win32' ? name.toUpperCase() : name] = value
  }
  for (const name of PROXY_ENV_VARS) copy(name)
  if (Object.keys(out).length === 0) {
    const system = systemProxies.get(CHILD_PROXY_ORIGINS[target])
    if (system) {
      out.HTTPS_PROXY = system
      out.HTTP_PROXY = system
    }
  }
  if (Object.keys(out).length > 0) {
    const excluded = (read('NO_PROXY') || read('no_proxy') || '').split(',')
    out.NO_PROXY = [...new Set([...excluded.map((v) => v.trim()).filter(Boolean), ...LOOPBACK])].join(',')
  }
  for (const name of CA_ENV_VARS) copy(name)
  return out
}
