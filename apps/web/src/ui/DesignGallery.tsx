// 设计画廊（/design）：token、基础组件与两种外壳放在同一页，
// 让后续迭代先对照现有语言，而不是另起一套样式。#152 视觉返工。
// 开发构建免登录；预览/生产构建需先有会话，避免成为公开页面。
import { ApartmentOutlined, FileSearchOutlined, TeamOutlined } from '@ant-design/icons'
import { Button, Input } from 'antd'
import { color, density, font, radius, shadow, space, tint } from '../theme/tokens.js'
import { AppShell, type ShellMenuItem } from './AppShell.js'
import { AuthLayout } from './AuthLayout.js'
import { ContentCard } from './ContentCard.js'
import { EmptyState } from './EmptyState.js'
import { FormField } from './FormField.js'
import { PageHeader } from './PageHeader.js'
import { StatusTag } from './StatusTag.js'

const SWATCHES: ReadonlyArray<readonly [string, string]> = [
  ['brand', color.brand],
  ['brand-strong', color.brandStrong],
  ['brand-soft', color.brandSoft],
  ['page', color.page],
  ['surface', color.surface],
  ['text', color.text],
  ['text-secondary', color.textSecondary],
  ['border', color.border],
  ['success', color.success],
  ['warning', color.warning],
  ['danger', color.danger],
  ['success-soft', tint.successSoft],
  ['warning-soft', tint.warningSoft],
  ['danger-soft', tint.dangerSoft],
]

const GALLERY_MENUS: readonly ShellMenuItem[] = [
  {
    key: 'org',
    path: '/admin/org',
    label: '组织架构',
    group: '组织与权限',
    icon: <ApartmentOutlined />,
  },
  {
    key: 'users',
    path: '/admin/users',
    label: '用户管理',
    group: '组织与权限',
    icon: <TeamOutlined />,
  },
  {
    key: 'audit',
    path: '/admin/audit',
    label: '审计查询',
    group: '安全审计',
    icon: <FileSearchOutlined />,
  },
]

export function DesignGallery() {
  return (
    <div className="ne-gallery">
      <header className="ne-gallery__head">
        <div>
          <h1 className="ne-gallery__title">设计系统画廊</h1>
          <p className="ne-gallery__desc">
            开发构建免登录；预览/生产构建需先登录。色值、字号、间距与圆角都来自
            theme/tokens.ts；认证屏用 AuthLayout，登录后的主界面用 AppShell。
          </p>
        </div>
        <div className="ne-gallery__links">
          <a href="/">业务端</a>
          <a href="/admin">管理端</a>
        </div>
      </header>

      <section className="ne-gallery__section">
        <h2 className="ne-gallery__section-title">色板</h2>
        <div className="ne-gallery__swatches">
          {SWATCHES.map(([name, value]) => (
            <div className="ne-gallery__swatch" key={name}>
              <span className="ne-gallery__swatch-chip" style={{ background: value }} />
              <span className="ne-gallery__swatch-name">{name}</span>
              <code className="ne-gallery__swatch-value">{value}</code>
            </div>
          ))}
        </div>
      </section>

      <section className="ne-gallery__section">
        <h2 className="ne-gallery__section-title">字阶、间距与密度</h2>
        <div className="ne-gallery__split">
          <div className="ne-gallery__stack" style={{ flexDirection: 'column', alignItems: 'flex-start' }}>
            <span style={{ fontSize: font.size.display, fontWeight: font.weight.bold }}>28 · 页面标题</span>
            <span style={{ fontSize: font.size.xl, fontWeight: font.weight.semibold }}>20 · 卡片标题</span>
            <span style={{ fontSize: font.size.base }}>14 · 正文</span>
            <span style={{ fontSize: font.size.sm, color: color.textSecondary }}>13 · 辅助说明</span>
            <span style={{ fontSize: font.size.xs, color: color.textMuted }}>12 · 元信息</span>
          </div>
          <div>
            <p className="ne-gallery__note">
              认证模式：控件高 {density.auth.controlHeight}px，卡片内边距 {density.auth.cardPadding}px
            </p>
            <p className="ne-gallery__note">
              工作模式：控件高 {density.app.controlHeight}px，卡片内边距 {density.app.cardPadding}px
            </p>
            <div className="ne-gallery__stack">
              {Object.entries(space).map(([name, value]) => (
                <span className="ne-gallery__measure" key={name}>
                  <span className="ne-gallery__measure-bar" style={{ width: value }} />
                  {name} {value}
                </span>
              ))}
            </div>
            <div className="ne-gallery__stack">
              {Object.entries(radius).map(([name, value]) => (
                <span
                  className="ne-gallery__radius"
                  style={{ borderRadius: value, boxShadow: shadow.card }}
                  key={name}
                >
                  {name} {value}
                </span>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="ne-gallery__section">
        <h2 className="ne-gallery__section-title">基础组件</h2>
        <PageHeader
          title="页面标题"
          description="页面标题与操作区由 PageHeader 统一承载。"
          extra={<Button type="primary">主操作</Button>}
        />
        <div className="ne-gallery__stack">
          <StatusTag>中性</StatusTag>
          <StatusTag tone="brand">品牌</StatusTag>
          <StatusTag tone="success">已启用</StatusTag>
          <StatusTag tone="warning">待处理</StatusTag>
          <StatusTag tone="danger">已停用</StatusTag>
        </div>
        <div className="ne-gallery__split">
          <ContentCard title="表单卡片" description="FormField 统一标签、控件与帮助文本的间距。">
            <FormField label="登录名" help="帮助文本使用弱化字色。">
              <Input placeholder="请输入登录名" />
            </FormField>
            <FormField label="组织">
              <Input placeholder="请选择组织" />
            </FormField>
          </ContentCard>
          <ContentCard title="空状态">
            <EmptyState>暂无数据</EmptyState>
          </ContentCard>
        </div>
      </section>

      <section className="ne-gallery__section">
        <h2 className="ne-gallery__section-title">认证外壳 · AuthLayout</h2>
        <div className="ne-gallery__preview">
          <AuthLayout
            portal="admin"
            title="登录管理端"
            subtitle="认证屏幕统一使用左侧品牌叙事、右侧单任务卡片。"
            footer={
              <div className="ne-auth__row">
                <span className="ne-auth__hint">演示页脚</span>
                <a className="ne-auth__link" href="/design">
                  帮助
                </a>
              </div>
            }
          >
            <FormField label="登录名">
              <Input placeholder="请输入登录名" />
            </FormField>
            <FormField label="登录口令">
              <Input.Password placeholder="请输入登录口令" />
            </FormField>
            <Button block type="primary" size="large">
              登录
            </Button>
          </AuthLayout>
        </div>
      </section>

      <section className="ne-gallery__section">
        <h2 className="ne-gallery__section-title">管理外壳 · AppShell</h2>
        <div className="ne-gallery__preview">
          <AppShell
            portal="admin"
            menus={GALLERY_MENUS}
            activePath="/admin/org"
            onNavigate={() => undefined}
            user={{ name: '演示管理员', loginName: 'demo-admin', meta: '管理端' }}
            status={
              <span className="ne-shell__status">
                <span className="ne-shell__dot" />
                api 在线
              </span>
            }
            headerExtra={<StatusTag tone="brand">免问窗口已开启</StatusTag>}
            pageTitle="组织架构"
            pageDescription="管理端使用顶栏 + 分组侧栏 + 内容卡片，不使用登录页的左右叙事。"
          >
            <ContentCard title="演示卡片">
              <EmptyState>这里是管理页面内容</EmptyState>
            </ContentCard>
          </AppShell>
        </div>
      </section>

      <section className="ne-gallery__section">
        <h2 className="ne-gallery__section-title">业务外壳 · AppShell（无侧栏）</h2>
        <div className="ne-gallery__preview">
          <AppShell
            portal="business"
            user={{ name: '演示用户', loginName: 'demo-user', meta: '业务端' }}
            status={
              <span className="ne-shell__status">
                <span className="ne-shell__dot" />
                api 在线
              </span>
            }
            pageTitle="执法点位"
            pageDescription="业务端保持单列任务工作台，不复制管理端的导航结构。"
          >
            <ContentCard title="附近点位">
              <EmptyState>这里是业务页面内容</EmptyState>
            </ContentCard>
          </AppShell>
        </div>
      </section>
    </div>
  )
}