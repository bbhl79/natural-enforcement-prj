// 业务首页（#165，规格 §22）：点位与证据建立区按权限显隐。
// 只有一个作用域或一个可选组织时默认选中。浏览器测试只用 data-testid 定位。
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import type { CallerScope } from '@ne/contracts'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessHome } from '../src/session/BusinessHome.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

afterEach(cleanup)

function scope(
  id: string,
  permissions: CallerScope['roles'][number]['permissions'],
  orgs: CallerScope['orgs'],
): CallerScope {
  return {
    scopeKind: 'orgAffiliation',
    scopeId: id,
    dataScope: 'org',
    roles: [{ id: `role-${id}`, permissions, clearance: 'routine', categories: [] }],
    orgs,
  }
}

const ROOT = { orgId: 'org-root', displayName: '根组织' }
const BRANCH = { orgId: 'org-branch', displayName: '越秀分局' }

function renderHome(scopes: CallerScope[]): void {
  render(
    <WebProviders store={createAppStore()}>
      <BusinessHome scopes={scopes} />
    </WebProviders>,
  )
}

describe('业务首页的建立区', () => {
  it('没有任何角色持有 point:create 时不出现点位建立区', () => {
    renderHome([scope('scope-read', ['point:read', 'evidence:read'], [ROOT])])
    expect(screen.queryByTestId('point-create-form')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('没有任何角色持有 evidence:create 时不出现证据建立区', () => {
    renderHome([scope('scope-point', ['point:create'], [ROOT])])
    expect(screen.queryByTestId('evidence-create-form')).not.toBeInTheDocument()
    expect(screen.getByTestId('point-create-form')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('只有一个作用域和一个组织时，点位与证据都默认选中它', () => {
    renderHome([scope('scope-both', ['point:create', 'evidence:create'], [ROOT])])
    expect((screen.getByTestId('point-scope') as HTMLSelectElement).value).toBe('scope-both')
    expect((screen.getByTestId('point-org') as HTMLSelectElement).value).toBe('org-root')
    expect((screen.getByTestId('evidence-scope') as HTMLSelectElement).value).toBe('scope-both')
    expect((screen.getByTestId('evidence-org') as HTMLSelectElement).value).toBe('org-root')
    expect(screen.getByTestId('point-name')).toBeInTheDocument()
    expect(screen.getByTestId('point-lat')).toBeInTheDocument()
    expect(screen.getByTestId('point-lng')).toBeInTheDocument()
    expect(screen.getByTestId('point-create')).toBeInTheDocument()
    expect(screen.getByTestId('evidence-upload')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('有多个作用域或多个组织时不替调用者预选', () => {
    renderHome([
      scope('scope-a', ['point:create'], [ROOT, BRANCH]),
      scope('scope-b', ['evidence:create'], [ROOT]),
    ])
    expect((screen.getByTestId('point-scope') as HTMLSelectElement).value).toBe('')
    expect((screen.getByTestId('point-org') as HTMLSelectElement).value).toBe('')
    expect((screen.getByTestId('evidence-scope') as HTMLSelectElement).value).toBe('scope-b')
    expect((screen.getByTestId('evidence-org') as HTMLSelectElement).value).toBe('org-root')
  }, SLOW_QEMU_TIMEOUT_MS)
})
