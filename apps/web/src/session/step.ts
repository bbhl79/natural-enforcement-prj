import type { Portal } from '@ne/contracts'

export type HeldStep = 'changePassword' | 'secondFactor' | 'bindSecondFactor'

export interface StepCredential {
  portal: Portal
  step: HeldStep
  stepToken: string
  otpauthUri?: string
  secret?: string
  /** 客户端收到这张凭证的时刻（毫秒）。接口的 401 不区分口令不对和凭证过期，屏幕按它判过期。 */
  issuedAt?: number
}

/** 一次性明文。离开展示屏后不再留下。 */
export interface ShownRecoveryCodes {
  portal: Portal
  codes: readonly string[]
}
