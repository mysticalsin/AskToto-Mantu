import manifest from './managed-cli-pins.json'

/** Ids of the CLIs Métis installs itself. Versions and sha512 values live in managed-cli-pins.json. */
export type ManagedCliPinId = 'claude' | 'codex' | 'dust'

export interface ManagedCliPin {
  npmPackage: string
  version: string
  integrity: string
}

const PINS = manifest as Record<ManagedCliPinId, ManagedCliPin>

const TEST_PIN_SLOT = 'metis.managedCliPins.test'

function testPins(): Partial<Record<ManagedCliPinId, ManagedCliPin>> | null {
  if (process.env.VITEST !== 'true') return null
  const slot = (globalThis as Record<string, unknown>)[TEST_PIN_SLOT]
  if (!slot || typeof slot !== 'object') return null
  return slot as Partial<Record<ManagedCliPinId, ManagedCliPin>>
}

export function pinFor(id: ManagedCliPinId): ManagedCliPin {
  return testPins()?.[id] ?? PINS[id]
}

export function pinIsConcrete(pin: { version: string; integrity: string }): boolean {
  return pin.version !== 'TODO' && pin.version.length > 0 && /^sha512-[A-Za-z0-9+/]+={0,2}$/.test(pin.integrity)
}

/** Registry metadata for one pinned version. Never the floating `latest` tag. */
export function registryPinUrl(npmPackage: string, version: string): string {
  return `https://registry.npmjs.org/${npmPackage.replace('/', '%2f')}/${version}`
}

export function isRegistryTarballUrl(url: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  return (
    parsed.protocol === 'https:' &&
    parsed.hostname === 'registry.npmjs.org' &&
    parsed.username === '' &&
    parsed.password === '' &&
    parsed.pathname.endsWith('.tgz')
  )
}

export type PackumentDecision =
  | { ok: true; version: string; tarball: string; integrity: string }
  | { ok: false; reason: string }

/**
 * Accept a packument only when its version and sha512 equal the in-repo pin and the tarball URL is
 * https://registry.npmjs.org/. A matching integrity on a different version is still a refusal.
 */
export function decidePackument(
  pin: { version: string; integrity: string },
  packument: { version?: unknown; dist?: { tarball?: unknown; integrity?: unknown } }
): PackumentDecision {
  if (!pinIsConcrete(pin)) return { ok: false, reason: 'managed CLI pin is a placeholder' }
  if (typeof packument.version !== 'string' || packument.version !== pin.version) {
    return { ok: false, reason: `managed CLI version does not match pinned ${pin.version}` }
  }
  if (typeof packument.dist?.integrity !== 'string' || packument.dist.integrity !== pin.integrity) {
    return { ok: false, reason: 'managed CLI integrity does not match the pinned sha512' }
  }
  const tarball = packument.dist.tarball
  if (typeof tarball !== 'string' || !isRegistryTarballUrl(tarball)) {
    return { ok: false, reason: 'managed CLI tarball must be an https registry.npmjs.org .tgz' }
  }
  return { ok: true, version: pin.version, tarball, integrity: pin.integrity }
}
