import type { ReactNode } from 'react'
import { ConfigProvider } from 'antd'
import {
  AuditOutlined,
  BulbOutlined,
  FileProtectOutlined,
  SafetyCertificateFilled,
  TeamOutlined,
} from '@ant-design/icons'
import type { Portal } from '@ne/contracts'
import { authTheme } from '../theme/antd.js'
import { SYSTEM_NAME } from './system-name.js'

export interface AuthLayoutProps {
  portal: Portal
  title: string
  subtitle?: string
  children: ReactNode
  footer?: ReactNode
  notice?: ReactNode
}

const VALUES = [
  { icon: <FileProtectOutlined />, label: '全程办案' },
  { icon: <TeamOutlined />, label: '协同联动' },
  { icon: <AuditOutlined />, label: '程序合规' },
  { icon: <BulbOutlined />, label: '智能辅助' },
]

// 认证流程的统一骨架：左侧品牌叙事，右侧单任务卡片。
// 登录后的主界面使用 AppShell，不复用这块左右分栏。
export function AuthLayout({ portal, title, subtitle, children, footer, notice }: AuthLayoutProps) {
  return (
    <ConfigProvider theme={authTheme}>
      <div className="ne-auth">
        <div className="ne-auth__mobile">
          <span className="ne-auth__mark" aria-hidden="true">
            <SafetyCertificateFilled />
          </span>
          <p className="ne-auth__mobile-system" data-testid="system-name-mobile">
            {SYSTEM_NAME}
          </p>
        </div>
        <aside className="ne-auth__brand">
          <span className="ne-auth__decor ne-auth__decor--ring" aria-hidden="true" />
          <span className="ne-auth__decor ne-auth__decor--ring-small" aria-hidden="true" />
          <span className="ne-auth__decor ne-auth__decor--diamond" aria-hidden="true" />
          <div className="ne-auth__brand-inner">
            <span className="ne-auth__mark" aria-hidden="true">
              <SafetyCertificateFilled />
            </span>
            <h1 className="ne-auth__system" data-testid="system-name">
              {SYSTEM_NAME}
            </h1>
            <p className="ne-auth__system-sub">自然资源行政执法 · 监督监管与执法协同</p>
            <ul className="ne-auth__bullets">
              {VALUES.map((item) => (
                <li className="ne-auth__bullet" key={item.label}>
                  <span className="ne-auth__bullet-icon" aria-hidden="true">
                    {item.icon}
                  </span>
                  {item.label}
                </li>
              ))}
            </ul>
          </div>
          <p className="ne-auth__brand-foot">统一身份 · 分级授权 · 全程留痕</p>
        </aside>

        <main className="ne-auth__main">
          <div className="ne-auth__card">
            <span className="ne-auth__portal">{portal === 'admin' ? '管理端' : '业务端'}</span>
            <h2 className="ne-auth__title">{title}</h2>
            {subtitle ? <p className="ne-auth__subtitle">{subtitle}</p> : null}
            {notice ? <div className="ne-auth__notice">{notice}</div> : null}
            <div className="ne-auth__body">{children}</div>
            {footer}
            {import.meta.env.DEV ? (
              <p className="ne-auth__hint">预置账号详见项目文档，初始密码统一为 123456</p>
            ) : null}
          </div>
        </main>
      </div>
    </ConfigProvider>
  )
}