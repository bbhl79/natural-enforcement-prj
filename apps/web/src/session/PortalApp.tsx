import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Portal } from '@ne/contracts'
import { setApiFetch } from '../api.js'
import { AccountPasswordScreen } from './AccountPasswordScreen.js'
import { ForcedPasswordScreen } from './ForcedPasswordScreen.js'
import { LoginScreen } from './LoginScreen.js'
import { SecondFactorScreen } from './SecondFactorScreen.js'
import { accessToken } from './memory.js'
import {
  accountPasswordPath,
  forcedPasswordPath,
  loginPath,
  secondFactorPath,
} from './paths.js'
import type { StepCredential } from './step.js'

export interface PortalAppProps {
  portal: Portal
  fetchImpl?: typeof fetch
  home: ReactNode
  signedInLanding: string
}

function currentPath(): string {
  return window.location.pathname
}

export function PortalApp({ portal, fetchImpl, home, signedInLanding }: PortalAppProps) {
  if (fetchImpl) setApiFetch(fetchImpl)
  const [path, setPath] = useState(currentPath)
  const [signedIn, setSignedIn] = useState(accessToken() !== null)
  const [step, setStep] = useState<StepCredential | null>(null)
  const stepRef = useRef<StepCredential | null>(null)
  const hold = (next: StepCredential | null): void => {
    stepRef.current = next
    setStep(next)
  }
  void step

  useEffect(() => {
    const sync = (): void => {
      const next = currentPath()
      const hasSession = accessToken() !== null
      const passwordStep = next === forcedPasswordPath(portal)
      const factorStep = next === secondFactorPath(portal)
      const held = stepRef.current
      const heldPassword = held?.portal === portal && held.step === 'changePassword'
      const heldFactor = held?.portal === portal && held.step === 'secondFactor'
      if (
        !hasSession &&
        ((passwordStep && !heldPassword) ||
          (factorStep && !heldFactor) ||
          (next !== loginPath(portal) && !passwordStep && !factorStep))
      ) {
        window.history.replaceState(null, '', loginPath(portal))
      } else if (hasSession && (next === loginPath(portal) || passwordStep || factorStep)) {
        hold(null)
        window.history.replaceState(null, '', signedInLanding)
      }
      setPath(currentPath())
      setSignedIn(accessToken() !== null)
    }
    if (accessToken() === null && signedIn) setSignedIn(false)
    sync()
    window.addEventListener('popstate', sync)
    return () => window.removeEventListener('popstate', sync)
  }, [path, portal, signedIn, signedInLanding])

  if (signedIn && path === accountPasswordPath(portal)) {
    return (
      <AccountPasswordScreen
        portal={portal}
        fetchImpl={fetchImpl}
        onSignedOut={() => {
          hold(null)
          setSignedIn(false)
        }}
      />
    )
  }

  if (!signedIn) {
    const held = stepRef.current
    if (path === forcedPasswordPath(portal) && held?.portal === portal && held.step === 'changePassword') {
      return (
        <ForcedPasswordScreen
          portal={portal}
          step={held}
          fetchImpl={fetchImpl}
          onStep={hold}
          onSession={() => hold(null)}
        />
      )
    }
    if (path === secondFactorPath(portal) && held?.portal === portal && held.step === 'secondFactor') {
      return (
        <SecondFactorScreen
          portal={portal}
          step={held}
          fetchImpl={fetchImpl}
          onStep={hold}
          onSession={() => hold(null)}
        />
      )
    }
    return (
      <LoginScreen
        portal={portal}
        fetchImpl={fetchImpl}
        onStep={hold}
        onSession={() => hold(null)}
      />
    )
  }
  return home
}
