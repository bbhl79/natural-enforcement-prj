import type { Portal } from '@ne/contracts'

export type HeldStep = 'changePassword' | 'secondFactor'

export interface StepCredential {
  portal: Portal
  step: HeldStep
  stepToken: string
}
