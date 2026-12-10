// 界面显示名（#152）：契约里的英文标识只用于接口和测试，界面上显示中文。
// 权限点用契约目录里的中文显示名；密级、范畴、三员角色用规格里的中文名。
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import {
  CATEGORIES,
  CLEARANCES,
  PERMISSIONS,
  PRESET_ADMIN_ROLES,
  type CallerScope,
} from '@ne/contracts'
import CreatePointForm from '../src/components/CreatePointForm.js'
import EvidencePanel from '../src/components/EvidencePanel.js'
import {
  categoryLabel,
  clearanceLabel,
  permissionLabel,
  presetRoleLabel,
} from '../src/lib/labels.js'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

afterEach(() => {
  cleanup()
})

function scopeWithMark(): CallerScope {
  return {
    scopeKind: 'orgAffiliation',
    scopeId: 'scope-mark',
    dataScope: 'org',
    roles: [
      {
        id: 'role-mark',
        code: 'role-mark',
        permissions: ['point:create', 'evidence:create', 'mark:assign'],
        clearance: 'controlled',
        categories: ['clue'],
      },
    ],
    orgs: [{ orgId: 'org-root', displayName: '广州市规划和自然资源局' }],
  }
}

function optionsOf(testId: string): HTMLOptionElement[] {
  const select = screen.getByTestId(testId)
  if (!(select instanceof HTMLSelectElement)) throw new Error(`${testId} 不是下拉框`)
  return Array.from(select.options)
}

describe('界面显示名', () => {
  it('权限点显示契约目录里的中文显示名；目录之外的标识不另造名字', () => {
    for (const item of PERMISSIONS) expect(permissionLabel(item.id)).toBe(item.displayName)
    expect(permissionLabel('point:read')).toBe('查看点位')
    expect(permissionLabel('not:in:catalog')).toBe('not:in:catalog')
  })

  it('密级与范畴显示规格 §14 的中文名', () => {
    expect(CLEARANCES.map(clearanceLabel)).toEqual(['常规', '受限', '受控'])
    expect(CATEGORIES.map(categoryLabel)).toEqual(['举报人', '线索', '图斑'])
  })

  it('三员角色显示库里的中文名，没有三员角色时是「无」', () => {
    expect(PRESET_ADMIN_ROLES.map(presetRoleLabel)).toEqual(['系统管理员', '安全管理员', '审计管理员'])
    expect(presetRoleLabel(null)).toBe('无')
  })

  it('业务首页的密级下拉显示中文，值仍是契约里的标识', () => {
    render(
      <WebProviders store={createAppStore()}>
        <CreatePointForm scopes={[scopeWithMark()]} />
        <EvidencePanel scopes={[scopeWithMark()]} />
      </WebProviders>,
    )
    for (const testId of ['point-create-mark', 'evidence-create-mark']) {
      expect(optionsOf(testId).map((option) => option.text)).toEqual(['', '常规', '受限', '受控'])
      expect(optionsOf(testId).map((option) => option.value)).toEqual([
        '',
        'routine',
        'restricted',
        'controlled',
      ])
    }
  }, SLOW_QEMU_TIMEOUT_MS)
})
