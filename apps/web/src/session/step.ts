import type { Portal } from '@ne/contracts'

export type HeldStep = 'changePassword' | 'secondFactor' | 'bindSecondFactor'

export interface StepCredential {
  portal: Portal
  step: HeldStep
  stepToken: string
  otpauthUri?: string
  secret?: string
}

/** 一次性明文。离开展示屏后不再留下。 */
export interface ShownRecoveryCodes {
  portal: Portal
  codes: readonly string[]
}
