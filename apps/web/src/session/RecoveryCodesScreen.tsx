import { Button } from 'antd'
import type { Portal } from '@ne/contracts'

export interface RecoveryCodesScreenProps {
  portal: Portal
  codes: readonly string[]
  onContinue: (portal: Portal) => void
  landing: string
}

export function RecoveryCodesScreen({ portal, codes, onContinue, landing }: RecoveryCodesScreenProps) {
  return (
    <section data-testid="login-recovery-codes">
      {codes.map((code) => (
        <output key={code} data-testid="recovery-code-value">
          {code}
        </output>
      ))}
      <Button
        data-testid="recovery-codes-continue"
        htmlType="button"
        onClick={() => {
          onContinue(portal)
          window.history.pushState(null, '', landing)
          window.dispatchEvent(new PopStateEvent('popstate'))
        }}
      >
        继续
      </Button>
    </section>
  )
}
