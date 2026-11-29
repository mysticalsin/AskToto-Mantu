import { lazy, Suspense, type ComponentProps, type JSX } from 'react'
import { AgentStatus } from './AgentStatus'

const SignInWallChunk = lazy(() => import('./SignInWall').then((m) => ({ default: m.SignInWall })))
const LicenseGateChunk = lazy(() => import('./LicenseGate').then((m) => ({ default: m.LicenseGate })))

const gateFallback = <AgentStatus kind="loading" size="hero" />

export function LicenseGate(props: ComponentProps<typeof LicenseGateChunk>): JSX.Element {
  return (
    <Suspense fallback={gateFallback}>
      <LicenseGateChunk {...props} />
    </Suspense>
  )
}

export function SignInWall(props: ComponentProps<typeof SignInWallChunk>): JSX.Element {
  return (
    <Suspense fallback={gateFallback}>
      <SignInWallChunk {...props} />
    </Suspense>
  )
}
