import { describe, expect, it } from 'vitest'
import type { CallerScope } from '@ne/contracts'
import { dataScopeLabel, scopeLabel } from '../src/lib/scope-label.js'

function scope(dataScope: CallerScope['dataScope'], orgs: CallerScope['orgs']): CallerScope {
  return {
    scopeKind: 'orgAffiliation',
    scopeId: '9f1c1f6e-0f1a-4a0a-9a0a-2f0f0a0a0a0a',
    dataScope,
    roles: [],
    orgs,
  }
}

describe('数据范围与作用域显示名', () => {
  it('四档数据范围都显示中文含义，不露代码', () => {
    expect(['all', 'subtree', 'org', 'self'].map((value) => dataScopeLabel(value as 'all'))).toEqual([
      '全部组织',
      '本级及下级',
      '仅本级',
      '仅本人',
    ])
    expect(dataScopeLabel(null)).toBe('不套用数据范围')
  })

  it('作用域按组织名与数据范围显示，不露作用域标识', () => {
    const label = scopeLabel(
      scope('subtree', [
        { orgId: 'org-root', displayName: '广州市规划和自然资源局' },
        { orgId: 'org-branch', displayName: '越秀分局' },
      ]),
    )
    expect(label).toBe('广州市规划和自然资源局、越秀分局（本级及下级）')
    expect(label).not.toContain('9f1c1f6e')
    expect(scopeLabel(scope('self', []))).toBe('仅本人')
  })

  it('组织多时只列第一个并给出个数', () => {
    const orgs = ['广州市规划和自然资源局', '执法监督处', '越秀分局'].map((displayName, index) => ({
      orgId: `org-${index}`,
      displayName,
    }))
    expect(scopeLabel(scope('all', orgs))).toBe('广州市规划和自然资源局等 3 个组织（全部组织）')
  })
})
