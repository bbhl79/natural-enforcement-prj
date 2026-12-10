// 一次允许（规格 §14）。同一条有效归属上的同一个角色要同时盖住权限点、安全标记和数据范围。
import { describe, expect, it } from 'vitest'
import {
  decideJointAllowance,
  decidePointAllowance,
  type AllowanceAffiliation,
  type AllowanceRole,
  type AllowanceTarget,
} from './allowance.js'

const ROOT = 'org-root'
const CHILD = 'org-child'
const OTHER = 'org-other'
const USER = 'user-1'

const ROUTINE: AllowanceTarget['mark'] = { clearance: 'routine', categories: [] }

function affiliation(overrides: Partial<AllowanceAffiliation> = {}): AllowanceAffiliation {
  return {
    id: 'aff-1',
    enabled: true,
    organizationId: ROOT,
    dataScope: 'all',
    userId: USER,
    roles: [
      {
        id: 'role-1',
        enabled: true,
        permissions: ['point:read'],
        clearance: 'routine',
        categories: [],
      },
    ],
    ...overrides,
  }
}

function target(overrides: Partial<AllowanceTarget> = {}): Omit<AllowanceTarget, 'writable'> {
  return {
    orgId: ROOT,
    createdBy: USER,
    mark: ROUTINE,
    orgEnabled: true,
    ...overrides,
  }
}

describe('一次允许',
  () => {
    it('同一条归属上的同一个角色同时盖住权限点、主体许可和数据范围时允许', () => {
      expect(decidePointAllowance([affiliation()], target(), 'point:read', USER)).toEqual({
        allowed: true,
      })
    })

    it('权限点和主体许可分在两个角色上时不算一次允许', () => {
      const split = affiliation({
        roles: [
          {
            id: 'role-read',
            enabled: true,
            permissions: ['point:read'],
            clearance: 'routine',
            categories: [],
          },
          {
            id: 'role-clearance',
            enabled: true,
            permissions: ['business:enter'],
            clearance: 'restricted',
            categories: ['clue'],
          },
        ],
      })
      const marked = target({ mark: { clearance: 'restricted', categories: ['clue'] } })
      expect(decidePointAllowance([split], marked, 'point:read', USER)).toEqual({
        allowed: false,
        reason: 'mark',
      })
    })

    it('没有任何一处 point:read 时是没有权限点，而不是范围不符', () => {
      const none = affiliation({ roles: [{ id: 'role-1', enabled: true, permissions: ['business:enter'], clearance: 'controlled', categories: ['informant', 'clue', 'parcel'] }] })
      expect(decidePointAllowance([none], target(), 'point:read', USER)).toEqual({
        allowed: false,
        reason: 'permission',
      })
    })

    it('有 point:read 但数据范围盖不住目标组织时是范围不符', () => {
      const local = affiliation({ dataScope: 'org', organizationId: CHILD })
      expect(decidePointAllowance([local], target({ orgId: OTHER }), 'point:read', USER)).toEqual({
        allowed: false,
        reason: 'scope',
      })
    })

    it('仅本人还要求创建人是该用户；创建人为空的旧记录不通过', () => {
      const self = affiliation({ dataScope: 'self', organizationId: ROOT })
      expect(decidePointAllowance([self], target({ createdBy: null }), 'point:read', USER)).toEqual({
        allowed: false,
        reason: 'scope',
      })
      expect(decidePointAllowance([self], target({ createdBy: 'someone-else' }), 'point:read', USER)).toEqual({
        allowed: false,
        reason: 'scope',
      })
      expect(decidePointAllowance([self], target({ createdBy: USER }), 'point:read', USER).allowed).toBe(true)
    })

    it('本组织及下级盖住子节点，盖不住兄弟或上级', () => {
      const subtree = affiliation({ dataScope: 'subtree', organizationId: CHILD })
      const tree = new Map<string, string | null>([
        [ROOT, null],
        [CHILD, ROOT],
        ['org-grandchild', CHILD],
        [OTHER, ROOT],
      ])
      expect(
        decidePointAllowance([subtree], target({ orgId: 'org-grandchild' }), 'point:read', USER, tree).allowed,
      ).toBe(true)
      expect(decidePointAllowance([subtree], target({ orgId: OTHER }), 'point:read', USER, tree)).toEqual({
        allowed: false,
        reason: 'scope',
      })
      expect(decidePointAllowance([subtree], target({ orgId: ROOT }), 'point:read', USER, tree)).toEqual({
        allowed: false,
        reason: 'scope',
      })
    })

    it('主体许可盖不住标记时是标记不符：等级不足，或范畴不是子集', () => {
      const reader = affiliation()
      expect(
        decidePointAllowance([reader], target({ mark: { clearance: 'restricted', categories: [] } }), 'point:read', USER),
      ).toEqual({ allowed: false, reason: 'mark' })
      const partial = affiliation({
        roles: [
          {
            id: 'role-1',
            enabled: true,
            permissions: ['point:read'],
            clearance: 'controlled',
            categories: ['clue'],
          },
        ],
      })
      expect(
        decidePointAllowance(
          [partial],
          target({ mark: { clearance: 'restricted', categories: ['clue', 'parcel'] } }),
          'point:read',
          USER,
        ),
      ).toEqual({ allowed: false, reason: 'mark' })
      expect(
        decidePointAllowance(
          [partial],
          target({ mark: { clearance: 'restricted', categories: [] } }),
          'point:read',
          USER,
        ).allowed,
      ).toBe(true)
    })

    it('停用的归属和停用的角色不参加判定', () => {
      const paused = affiliation({ enabled: false })
      expect(decidePointAllowance([paused], target(), 'point:read', USER)).toEqual({
        allowed: false,
        reason: 'permission',
      })
      const disabledRole = affiliation({
        roles: [{ id: 'role-1', enabled: false, permissions: ['point:read'], clearance: 'controlled', categories: [] }],
      })
      expect(decidePointAllowance([disabledRole], target(), 'point:read', USER)).toEqual({
        allowed: false,
        reason: 'permission',
      })
    })

    it('被停用组织上的点位可以读，不能写', () => {
      const holder = affiliation({
        roles: [
          {
            id: 'role-1',
            enabled: true,
            permissions: ['point:read', 'point:create'],
            clearance: 'routine',
            categories: [],
          },
        ],
      })
      const disabled = target({ orgEnabled: false })
      expect(decidePointAllowance([holder], disabled, 'point:read', USER)).toEqual({ allowed: true })
      expect(decidePointAllowance([holder], disabled, 'point:create', USER)).toEqual({
        allowed: false,
        reason: 'disabled-org',
      })
    })

    it('多条归属里有一条完全成立即允许', () => {
      const narrow = affiliation({ id: 'aff-narrow', dataScope: 'org', organizationId: OTHER })
      const wide = affiliation({ id: 'aff-wide', dataScope: 'all' })
      expect(decidePointAllowance([narrow, wide], target(), 'point:read', USER).allowed).toBe(true)
    })
  },
)

describe('同一个角色同时满足多项要求', () => {
  const create = { permission: 'evidence:create' as const, target: target() }
  const read = { permission: 'point:read' as const, target: target({ orgId: OTHER, createdBy: 'someone-else' }) }

  function role(
    id: string,
    permissions: AllowanceRole['permissions'],
    clearance: AllowanceRole['clearance'] = 'controlled',
    categories: AllowanceRole['categories'] = [],
  ): AllowanceRole {
    return { id, enabled: true, permissions, clearance, categories }
  }

  it('同一条归属上的同一个角色持有两个权限点，并盖住各自的目标时允许', () => {
    const whole = affiliation({
      roles: [role('role-both', ['evidence:create', 'point:read'])],
    })
    expect(decideJointAllowance([whole], [create, read], USER)).toEqual({ allowed: true })
  })

  it('两个角色各持一半时拒绝，理由是没有权限点', () => {
    const split = affiliation({
      roles: [role('role-create', ['evidence:create']), role('role-read', ['point:read'])],
    })
    expect(decideJointAllowance([split], [create, read], USER)).toEqual({
      allowed: false,
      reason: 'permission',
      failed: -1,
    })
  })

  it('两条归属各有一个角色满足一半时同样拒绝', () => {
    const creator = affiliation({ id: 'aff-create', roles: [role('role-create', ['evidence:create'])] })
    const reader = affiliation({ id: 'aff-read', roles: [role('role-read', ['point:read'])] })
    expect(decideJointAllowance([creator, reader], [create, read], USER)).toEqual({
      allowed: false,
      reason: 'permission',
      failed: -1,
    })
  })

  it('同一个角色持有两个权限点但读不到目标点位时，报这一项的范围不符', () => {
    const local = affiliation({
      dataScope: 'org',
      organizationId: ROOT,
      roles: [role('role-both', ['evidence:create', 'point:read'])],
    })
    expect(decideJointAllowance([local], [create, read], USER)).toEqual({
      allowed: false,
      reason: 'scope',
      failed: 1,
    })
  })

  it('同一个角色持有两个权限点但许可盖不住目标标记时，报这一项的标记不符', () => {
    const narrow = affiliation({
      roles: [role('role-both', ['evidence:create', 'point:read'], 'routine')],
    })
    const marked = { permission: 'point:read' as const, target: target({ mark: { clearance: 'restricted', categories: [] } }) }
    expect(decideJointAllowance([narrow], [create, marked], USER)).toEqual({
      allowed: false,
      reason: 'mark',
      failed: 1,
    })
  })

  it('一个角色卡在权限点、另一个角色走得远时，取走得远的那一条', () => {
    const mixed = affiliation({
      roles: [role('role-create', ['evidence:create']), role('role-both', ['evidence:create', 'point:read'], 'routine')],
    })
    const marked = { permission: 'point:read' as const, target: target({ mark: { clearance: 'restricted', categories: [] } }) }
    expect(decideJointAllowance([mixed], [create, marked], USER)).toEqual({
      allowed: false,
      reason: 'mark',
      failed: 1,
    })
  })

  it('停用的归属和停用的角色不参加判定', () => {
    const paused = affiliation({ enabled: false, roles: [role('role-both', ['evidence:create', 'point:read'])] })
    expect(decideJointAllowance([paused], [create, read], USER)).toEqual({
      allowed: false,
      reason: 'permission',
      failed: -1,
    })
    const disabledRole = affiliation({
      roles: [{ ...role('role-both', ['evidence:create', 'point:read']), enabled: false }],
    })
    expect(decideJointAllowance([disabledRole], [create, read], USER)).toEqual({
      allowed: false,
      reason: 'permission',
      failed: -1,
    })
  })
})
