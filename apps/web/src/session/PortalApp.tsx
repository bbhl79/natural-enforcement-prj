import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Portal } from '@ne/contracts'
import { setApiFetch } from '../api.js'
import { AccountPasswordScreen } from './AccountPasswordScreen.js'
import { AccountRecoveryScreen } from './AccountRecoveryScreen.js'
import { BindScreen } from './BindScreen.js'
import { ForcedPasswordScreen } from './ForcedPasswordScreen.js'
import { LoginScreen } from './LoginScreen.js'
import { RecoveryCodesScreen } from './RecoveryCodesScreen.js'
import { SecondFactorScreen } from './SecondFactorScreen.js'
import { refreshAccess } from './browser-refresh.js'
import { signedInLandingFor } from './landing.js'
import { accessToken } from './memory.js'
import {
  accountPasswordPath,
  accountRecoveryPath,
  bindPath,
  forcedPasswordPath,
  loginPath,
  recoveryCodesPath,
  secondFactorPath,
} from './paths.js'
import { rememberBusinessReturnTo } from './return-to.js'
import type { ShownRecoveryCodes, StepCredential } from './step.js'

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
  const [signedIn, setSignedIn] = useState(accessToken() !== null)
  const [restored, setRestored] = useState(
    () => accessToken() !== null || currentPath() === loginPath(portal),
  )
  const [step, setStep] = useState<StepCredential | null>(null)
  const stepRef = useRef<StepCredential | null>(null)
  const [codes, setCodes] = useState<ShownRecoveryCodes | null>(null)
  const codesRef = useRef<ShownRecoveryCodes | null>(null)
  const [accountCodes, setAccountCodes] = useState<readonly string[] | null>(null)
  const [at, setAt] = useState(currentPath)
  const hold = (next: StepCredential | null): void => {
    // 收到凭证的时刻记在凭证上：接口的 401 不区分口令不对和凭证过期，鉴别屏按它判过期。
    const stamped = next === null ? null : { ...next, issuedAt: next.issuedAt ?? Date.now() }
    stepRef.current = stamped
    setStep(stamped)
  }
  const showCodes = (next: ShownRecoveryCodes | null): void => {
    codesRef.current = next
    setCodes(next)
  }
  void step
  void codes

  useEffect(() => {
    if (restored) return
    let cancelled = false
    void (async () => {
      try {
        const outcome = await refreshAccess(fetchImpl ?? fetch)
        if (cancelled || accessToken() !== null) return
        if (outcome.ok) setSignedIn(true)
      } catch {
        // 没有可恢复的刷新凭证时，按未登录继续。
      } finally {
        if (!cancelled) setRestored(true)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [fetchImpl, restored])

  useEffect(() => {
    if (!restored) return
    const sync = (): void => {
      const next = currentPath()
      const hasSession = accessToken() !== null
      const passwordStep = next === forcedPasswordPath(portal)
      const factorStep = next === secondFactorPath(portal)
      const bindingStep = next === bindPath(portal)
      const showingCodes = next === recoveryCodesPath(portal)
      const held = stepRef.current
      const shown = codesRef.current
      const heldPassword = held?.portal === portal && held.step === 'changePassword'
      const heldFactor = held?.portal === portal && held.step === 'secondFactor'
      const heldBind = held?.portal === portal && held.step === 'bindSecondFactor'
      const heldCodes = shown?.portal === portal
      const accountPath = next === accountPasswordPath(portal) || next === accountRecoveryPath(portal)
      const unfinished =
        (passwordStep && !heldPassword) ||
        (factorStep && !heldFactor) ||
        (bindingStep && !heldBind) ||
        (showingCodes && !heldCodes) ||
        (next !== loginPath(portal) &&
          !passwordStep &&
          !factorStep &&
          !bindingStep &&
          !showingCodes &&
          !accountPath)
      if (!hasSession && unfinished) {
        if (portal === 'business') rememberBusinessReturnTo()
        window.history.replaceState(null, '', loginPath(portal))
      } else if (hasSession && showingCodes && heldCodes) {
        hold(null)
      } else if (
        hasSession &&
        (next === loginPath(portal) || passwordStep || factorStep || bindingStep || (showingCodes && !heldCodes))
      ) {
        hold(null)
        showCodes(null)
        window.history.replaceState(null, '', signedInLandingFor(portal, signedInLanding))
        window.dispatchEvent(new PopStateEvent('popstate'))
      }
      if (next !== accountRecoveryPath(portal)) setAccountCodes(null)
      setAt(currentPath())
      setSignedIn(accessToken() !== null)
    }
    if (accessToken() === null && signedIn) setSignedIn(false)
    sync()
    window.addEventListener('popstate', sync)
    return () => window.removeEventListener('popstate', sync)
  }, [at, portal, restored, signedIn, signedInLanding])

  if (!restored) return <span hidden data-testid="session-restoring" />

  const path = at

  if (signedIn && path === accountRecoveryPath(portal)) {
    return (
      <AccountRecoveryScreen
        portal={portal}
        fetchImpl={fetchImpl}
        codes={accountCodes}
        onCodes={setAccountCodes}
      />
    )
  }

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
          onExpired={() => hold(null)}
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
          onCodes={showCodes}
          onExpired={() => hold(null)}
        />
      )
    }
    if (path === bindPath(portal) && held?.portal === portal && held.step === 'bindSecondFactor') {
      return (
        <BindScreen
          portal={portal}
          step={held}
          fetchImpl={fetchImpl}
          onCodes={showCodes}
          onSession={() => hold(null)}
          onExpired={() => hold(null)}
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
  const shown = codesRef.current
  if (path === recoveryCodesPath(portal) && shown?.portal === portal) {
    return (
      <RecoveryCodesScreen
        portal={portal}
        codes={shown.codes}
        landing={signedInLanding}
        onContinue={() => showCodes(null)}
      />
    )
  }
  return home
}
