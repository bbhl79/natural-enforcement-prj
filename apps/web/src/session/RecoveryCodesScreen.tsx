import { Button } from 'antd'
import type { Portal } from '@ne/contracts'
import { AuthLayout } from '../ui/AuthLayout.js'

export interface RecoveryCodesScreenProps {
  portal: Portal
  codes: readonly string[]
  onContinue: (portal: Portal) => void
  landing: string
}

export function RecoveryCodesScreen({ portal, codes, onContinue, landing }: RecoveryCodesScreenProps) {
  return (
    <AuthLayout
      portal={portal}
      title="请保存恢复码"
      subtitle="恢复码只显示这一次。请离线保存，每枚恢复码只能使用一次。"
      notice="丢失认证器时，恢复码是最后的登录凭证。"
    >
      <section data-testid="login-recovery-codes">
        <div className="ne-auth__codes">
          {codes.map((code) => (
            <output key={code} data-testid="recovery-code-value" className="ne-auth__code-item">
              {code}
            </output>
          ))}
        </div>
        <Button
          data-testid="recovery-codes-continue"
          htmlType="button"
          type="primary"
          size="large"
          block
          onClick={() => {
            onContinue(portal)
            window.history.pushState(null, '', landing)
            window.dispatchEvent(new PopStateEvent('popstate'))
          }}
        >
          继续
        </Button>
      </section>
    </AuthLayout>
  )
}