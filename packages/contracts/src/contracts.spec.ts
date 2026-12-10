// 契约 schema 行为单元测试（可缓存、零基础设施）
import { describe, expect, it } from 'vitest'
import {
  CreateEnforcementPointResultSchema,
  CreateEnforcementPointSchema,
  ENFORCEMENT_POINT_ENDPOINTS,
  ENFORCEMENT_POINT_ROUTES,
  HEALTH_ROUTES,
  HealthResultSchema,
  NearbyQuerySchema,
  NearbyResultSchema,
} from './enforcement-point.js'
import { HttpErrorSchema, ValidationErrorSchema } from './http-errors.js'
import { API_CONTRACT_ENDPOINTS } from './api-registry.js'
import { ADMIN_AUDIT_ENDPOINTS, ADMIN_AUDIT_ROUTES } from './admin-audit.js'
import { ADMIN_USER_ENDPOINTS, ADMIN_USER_ROUTES } from './admin-users.js'
import { ORGANIZATION_ENDPOINTS, ORGANIZATION_ROUTES } from './organization.js'
import { ADMIN_STEP_UP_ENDPOINTS, ADMIN_STEP_UP_ROUTES, StepUpRequestSchema } from './admin-step-up.js'
import {
  AUTH_ENDPOINTS,
  AUTH_ROUTES,
  RecoveryCodesIssuedSchema,
  RegenerateRecoveryCodesRequestSchema,
} from './auth.js'
import { PERMISSIONS } from './permissions.js'
import { RoleGrantBlockerSchema } from './admin-roles.js'
import { SecurityMarkSchema } from './enforcement-point.js'

function legalPoint(name: string) {
  return CreateEnforcementPointSchema.safeParse({
    name,
    lat: 0,
    lng: 0,
    scopeKind: 'orgAffiliation',
    scopeId: 'aff-1',
    orgId: 'org-root',
  })
}

describe('CreateEnforcementPointSchema', () => {
  it('接受合法点位', () => {
    expect(
      CreateEnforcementPointSchema.parse({
        name: '珠江新城执法点',
        lat: 23.1197,
        lng: 113.321,
        scopeKind: 'orgAffiliation',
        scopeId: 'aff-1',
        orgId: 'org-root',
      }),
    ).toMatchObject({ name: '珠江新城执法点' })
  })

  it('拒绝未知字段（strict）与越界坐标', () => {
    expect(
      CreateEnforcementPointSchema.safeParse({ name: 'x', lat: 0, lng: 0, extra: 1 }).success,
    ).toBe(false)
    expect(CreateEnforcementPointSchema.safeParse({ name: 'x', lat: 91, lng: 0 }).success).toBe(false)
  })

  it('拒绝包含 NUL 字节的名称（PostgreSQL text 无法存储，须入口即 400 而非数据库 500）', () => {
    expect(
      CreateEnforcementPointSchema.safeParse({ name: 'a\u0000b', lat: 0, lng: 0 }).success,
    ).toBe(false)
  })

  it('拒绝纯空白与首尾空白名称（#117 修复 DEF-0001 / 同根因收口 DEF-0002 输入卫生）', () => {
    // DEF-0001 反例：纯空白（单个空格 U+0020，fast-check 收缩后最小反例）
    expect(CreateEnforcementPointSchema.safeParse({ name: ' ', lat: 0, lng: 0 }).success).toBe(false)
    expect(CreateEnforcementPointSchema.safeParse({ name: '   ', lat: 0, lng: 0 }).success).toBe(false)
    // DEF-0002 反例：首尾空白填充绕过查重（基准名 + 尾随空格）
    expect(
      CreateEnforcementPointSchema.safeParse({ name: '点位查重-000000 ', lat: 0, lng: 0 }).success,
    ).toBe(false)
    expect(
      CreateEnforcementPointSchema.safeParse({ name: ' 珠江新城执法点', lat: 0, lng: 0 }).success,
    ).toBe(false)
    // 空白族全谱首尾均拒（空格/制表/换行/全角空格 U+3000）
    expect(CreateEnforcementPointSchema.safeParse({ name: '\t', lat: 0, lng: 0 }).success).toBe(false)
    expect(CreateEnforcementPointSchema.safeParse({ name: 'x\n', lat: 0, lng: 0 }).success).toBe(false)
    expect(CreateEnforcementPointSchema.safeParse({ name: '\u3000x', lat: 0, lng: 0 }).success).toBe(false)
    // 合法名称不受影响：内部空白照常接受（输入卫生只管首尾与控制字符）
    expect(legalPoint('珠江 新城执法点').success).toBe(true)
    expect(legalPoint('a').success).toBe(true)
  })

  it('拒绝控制字符与双向控制符（#134 修复 DEF-0003；与 validateOriginalName 同一 forbidden 集合）', () => {
    // 非空白 C0/C1、行/段分隔符、双向控制符：内嵌与独占均拒
    const forbidden = ['a\u0001b', '\u0001', 'a\u0007b', 'a\u001bb', 'a\u007fb', 'a\u0080b', 'a\u0085b', 'a\u2028b', 'a\u2029b', 'a\u202Ab', 'a\u202Eb', 'a\u2066b', 'a\u2069b']
    for (const name of forbidden) {
      expect(
        CreateEnforcementPointSchema.safeParse({ name, lat: 0, lng: 0 }).success,
        `应拒绝含控制字符的名称：${JSON.stringify(name)}`,
      ).toBe(false)
    }
    // NUL 仍拒（被 C0 集合覆盖，PostgreSQL text 无法存储）
    expect(CreateEnforcementPointSchema.safeParse({ name: 'a\u0000b', lat: 0, lng: 0 }).success).toBe(false)
    // 合法名称不受影响：普通标点/emoji/内部空格
    expect(legalPoint('珠江-新城_执法点 1').success).toBe(true)
    expect(legalPoint('点位🚩').success).toBe(true)
  })

  it('创建点位必须带 scopeKind、scopeId 和 orgId，组织归属和专班都接受', () => {
    const point = {
      name: '珠江新城执法点',
      lat: 23.1197,
      lng: 113.321,
      scopeKind: 'orgAffiliation' as const,
      scopeId: 'aff-1',
      orgId: 'org-root',
    }
    expect(CreateEnforcementPointSchema.parse(point)).toEqual(point)
    expect(CreateEnforcementPointSchema.parse({ ...point, scopeKind: 'taskforce' })).toEqual({
      ...point,
      scopeKind: 'taskforce',
    })
    expect(CreateEnforcementPointSchema.safeParse({ name: point.name, lat: point.lat, lng: point.lng }).success).toBe(
      false,
    )
  })
})

describe('CreateEnforcementPointResultSchema（create 类 {id} 响应契约）', () => {
  it('接受 {id} 响应', () => {
    expect(CreateEnforcementPointResultSchema.parse({ id: 42 })).toEqual({ id: 42 })
  })

  it('拒绝缺 id / 非整数 id / 多余字段', () => {
    expect(CreateEnforcementPointResultSchema.safeParse({}).success).toBe(false)
    expect(CreateEnforcementPointResultSchema.safeParse({ id: 1.5 }).success).toBe(false)
    expect(CreateEnforcementPointResultSchema.safeParse({ id: 1, extra: 1 }).success).toBe(false)
  })
})

describe('NearbyQuerySchema', () => {
  it('把字符串 query 参数 coerce 成数字', () => {
    expect(NearbyQuerySchema.parse({ lat: '23.1291', lng: '113.2644', radiusM: '500' })).toEqual({
      lat: 23.1291,
      lng: 113.2644,
      radiusM: 500,
    })
  })

  it('拒绝非数字字符串与越界半径', () => {
    expect(NearbyQuerySchema.safeParse({ lat: 'abc', lng: '113.26', radiusM: '1' }).success).toBe(false)
    expect(NearbyQuerySchema.safeParse({ lat: '23.1', lng: '113.26', radiusM: '0' }).success).toBe(false)
  })
})

describe('HealthResultSchema（健康检查响应契约）', () => {
  it('解析 {status, uptime}', () => {
    expect(HealthResultSchema.parse({ status: 'ok', uptime: 42 })).toEqual({ status: 'ok', uptime: 42 })
  })

  it('缺字段立即失败', () => {
    expect(HealthResultSchema.safeParse({ status: 'ok' }).success).toBe(false)
  })
})

describe('NearbyResultSchema', () => {
  it('解析真实响应形状', () => {
    const point = {
      id: 1,
      name: '越秀公园执法点',
      lat: 23.136,
      lng: 113.265,
      distanceM: 770.5,
      createdAt: '2026-11-25T00:00:00.000Z',
      orgId: 'org-root',
      mark: { clearance: 'routine', categories: [] },
      createdBy: null,
    }
    const r = NearbyResultSchema.parse({
      center: { lat: 23.1291, lng: 113.2644 },
      radiusM: 3000,
      points: [point],
    })
    expect(r.points).toEqual([point])
  })

  it('形状失配立即失败（fail fast）', () => {
    expect(() =>
      NearbyResultSchema.parse({ center: { lat: 1, lng: 2 }, radiusM: 3, points: [{ id: 'x' }] }),
    ).toThrow()
  })
})

describe('ValidationErrorSchema 与手写端点清单', () => {
  it('解析 400 校验错误载荷并拒绝缺 message', () => {
    expect(
      ValidationErrorSchema.parse({
        message: '契约校验失败',
        issues: [{ path: 'lat', code: 'too_big', message: 'Too big' }],
      }),
    ).toMatchObject({ message: '契约校验失败' })
    expect(
      ValidationErrorSchema.parse({
        message: 'Unexpected token',
        error: 'Bad Request',
        statusCode: 400,
      }),
    ).toMatchObject({ statusCode: 400 })
    expect(ValidationErrorSchema.safeParse({ issues: [] }).success).toBe(false)
  })

  it('端点契约清单覆盖全部公开路由并声明请求体/参数/响应 schema', () => {
    const keys = ENFORCEMENT_POINT_ENDPOINTS.map((e) => `${e.method.toUpperCase()} ${e.path}`)
    expect(keys).toEqual([
      `POST ${ENFORCEMENT_POINT_ROUTES.base}`,
      `GET ${ENFORCEMENT_POINT_ROUTES.nearby}`,
      `GET ${ENFORCEMENT_POINT_ROUTES.byId}`,
      `POST ${ENFORCEMENT_POINT_ROUTES.mark}`,
      `GET ${HEALTH_ROUTES.base}`,
    ])
    const createEp = ENFORCEMENT_POINT_ENDPOINTS.find(
      (e) => e.method === 'post' && e.path === ENFORCEMENT_POINT_ROUTES.base,
    )
    expect(createEp?.requestBody).toBe(CreateEnforcementPointSchema)
    expect(createEp?.responses[201]).toBe(CreateEnforcementPointResultSchema)
    expect(createEp?.responses[400]).toBe(ValidationErrorSchema)
  })

  it('注册表 API_CONTRACT_ENDPOINTS 包含全部手写端点（生成契约经同一注册表扩展）', () => {
    const keys = API_CONTRACT_ENDPOINTS.map((e) => `${e.method.toUpperCase()} ${e.path}`)
    expect(keys).toEqual(
      expect.arrayContaining([
        `POST ${ENFORCEMENT_POINT_ROUTES.base}`,
        `GET ${ENFORCEMENT_POINT_ROUTES.nearby}`,
        `GET ${HEALTH_ROUTES.base}`,
      ]),
    )
  })
})

describe('改标记契约', () => {
  it('mark:assign 在业务端，自定义角色可选用', () => {
    expect(PERMISSIONS.find((item) => item.id === 'mark:assign')).toEqual({
      id: 'mark:assign',
      displayName: '改标记',
      portal: 'business',
      customRoleAllowed: true,
    })
  })

  it('点位改标记是单独的 POST，正文带作用域和目标标记，专班和作用域归属都接受', () => {
    const endpoint = ENFORCEMENT_POINT_ENDPOINTS.find(
      (item) => item.method === 'post' && item.path === ENFORCEMENT_POINT_ROUTES.mark,
    )
    expect(endpoint?.bearer).toBe(true)
    expect(endpoint?.responses[200]).toBeDefined()
    expect(endpoint?.responses[403]).toBeDefined()
    expect(endpoint?.responses[404]).toBeDefined()
    const body = endpoint?.requestBody
    if (!body || !('safeParse' in body)) throw new Error('改标记正文不是 JSON schema')
    expect(
      body.safeParse({
        scopeKind: 'orgAffiliation',
        scopeId: 'aff-1',
        mark: { clearance: 'restricted', categories: ['clue'] },
      }).success,
    ).toBe(true)
    expect(
      body.safeParse({
        scopeKind: 'taskforce',
        scopeId: 'aff-1',
        mark: { clearance: 'routine', categories: [] },
      }).success,
    ).toBe(true)
    expect(
      body.safeParse({
        scopeKind: 'orgAffiliation',
        scopeId: 'aff-1',
        mark: { clearance: 'routine', categories: ['clue'] },
        name: 'not-an-update',
      }).success,
    ).toBe(false)
  })

  it('常规标记的范畴必须为空，受限和受控可以没有范畴', () => {
    expect(SecurityMarkSchema.safeParse({ clearance: 'routine', categories: [] }).success).toBe(true)
    expect(SecurityMarkSchema.safeParse({ clearance: 'routine', categories: ['informant'] }).success).toBe(false)
    expect(SecurityMarkSchema.safeParse({ clearance: 'controlled', categories: [] }).success).toBe(true)
    expect(
      SecurityMarkSchema.safeParse({ clearance: 'restricted', categories: ['clue', 'parcel'] }).success,
    ).toBe(true)
  })
})

describe('管理权限点全集', () => {
  it('管理端权限点都不允许自定义角色选用', () => {
    const admin = PERMISSIONS.filter((item) => item.portal === 'admin').map((item) => ({
      id: item.id,
      displayName: item.displayName,
      customRoleAllowed: item.customRoleAllowed,
    }))
    expect(admin).toEqual([
      { id: 'admin:enter', displayName: '进入管理后台', customRoleAllowed: false },
      { id: 'org:manage', displayName: '管理组织', customRoleAllowed: false },
      { id: 'user:manage', displayName: '管理用户', customRoleAllowed: false },
      { id: 'user:read', displayName: '查看用户', customRoleAllowed: false },
      { id: 'org:read', displayName: '查看组织', customRoleAllowed: false },
      { id: 'role:manage', displayName: '管理角色', customRoleAllowed: false },
      { id: 'grant:manage', displayName: '管理授权', customRoleAllowed: false },
      { id: 'taskforce:manage', displayName: '管理专班', customRoleAllowed: false },
      { id: 'session:revoke', displayName: '结束他人会话', customRoleAllowed: false },
      { id: 'lock:clear', displayName: '提前解锁', customRoleAllowed: false },
      { id: 'mfa:unbind', displayName: '解除双因素绑定', customRoleAllowed: false },
      { id: 'audit:read', displayName: '查询审计', customRoleAllowed: false },
      { id: 'audit:export', displayName: '导出审计', customRoleAllowed: false },
    ])
  })

  it('打开免问窗口进入契约注册表并声明 bearer，正文只接受六位动态口令', () => {
    const endpoint = ADMIN_STEP_UP_ENDPOINTS.find(
      (item) => item.method === 'post' && item.path === ADMIN_STEP_UP_ROUTES.stepUp,
    )
    expect(endpoint?.path).toBe('/api/admin/step-up')
    expect(endpoint?.bearer).toBe(true)
    expect(endpoint?.requestBody).toBe(StepUpRequestSchema)
    expect(endpoint?.responses[200]).toBeDefined()
    expect(endpoint?.responses[401]).toBeDefined()
    expect(endpoint?.responses[403]).toBeDefined()
    expect(API_CONTRACT_ENDPOINTS).toEqual(expect.arrayContaining([endpoint]))
    expect(StepUpRequestSchema.safeParse({ totp: '123456' }).success).toBe(true)
    expect(StepUpRequestSchema.safeParse({ totp: '123456', extra: true }).success).toBe(false)
    expect(StepUpRequestSchema.safeParse({ totp: '12345' }).success).toBe(false)
  })

  it('重新生成恢复码进入契约注册表并声明 bearer，正文只接受六位动态口令', () => {
    const endpoint = AUTH_ENDPOINTS.find(
      (item) => item.method === 'post' && item.path === AUTH_ROUTES.recoveryCodesRegenerate,
    )
    expect(endpoint?.path).toBe('/auth/recovery-codes/regenerate')
    expect(endpoint?.bearer).toBe(true)
    expect(endpoint?.requestBody).toBe(RegenerateRecoveryCodesRequestSchema)
    expect(endpoint?.responses[200]).toBe(RecoveryCodesIssuedSchema)
    expect(endpoint?.responses[400]).toBeDefined()
    expect(endpoint?.responses[401]).toBeDefined()
    expect(API_CONTRACT_ENDPOINTS).toEqual(expect.arrayContaining([endpoint]))
    expect(RegenerateRecoveryCodesRequestSchema.safeParse({ totp: '123456' }).success).toBe(true)
    expect(RegenerateRecoveryCodesRequestSchema.safeParse({ totp: '123456', recoveryCode: 'code' }).success).toBe(
      false,
    )
    expect(RegenerateRecoveryCodesRequestSchema.safeParse({ recoveryCode: 'code' }).success).toBe(false)
    expect(RecoveryCodesIssuedSchema.safeParse({ recoveryCodes: Array.from({ length: 10 }, (_, index) => `c${index}`) }).success).toBe(true)
    expect(RecoveryCodesIssuedSchema.safeParse({ recoveryCodes: ['only-one'] }).success).toBe(false)
  })
})

describe('运行时返回的状态码都写进了契约', () => {
  const declared = (endpoints: readonly { method: string; path: string; responses: Record<number, unknown> }[], method: string, path: string): Record<number, unknown> => {
    const endpoint = endpoints.find((item) => item.method === method && item.path === path)
    if (!endpoint) throw new Error(`契约里没有 ${method.toUpperCase()} ${path}`)
    return endpoint.responses
  }

  it('同一地址的鉴别退避（429）写在登录、二次因素、自愿改密、恢复码再生和免问窗口上', () => {
    const backoff = [
      declared(AUTH_ENDPOINTS, 'post', AUTH_ROUTES.login),
      declared(AUTH_ENDPOINTS, 'post', AUTH_ROUTES.secondFactor),
      declared(AUTH_ENDPOINTS, 'post', AUTH_ROUTES.password),
      declared(AUTH_ENDPOINTS, 'post', AUTH_ROUTES.recoveryCodesRegenerate),
      declared(ADMIN_STEP_UP_ENDPOINTS, 'post', ADMIN_STEP_UP_ROUTES.stepUp),
    ]
    for (const responses of backoff) expect(responses[429]).toBe(HttpErrorSchema)
    // 强制改密这一步不碰地址退避。
    expect(declared(AUTH_ENDPOINTS, 'post', AUTH_ROUTES.loginPassword)[429]).toBeUndefined()
  })

  it('新建用户的 422、重置口令的 404、组织新建的 404、组织停用与启用的 409 都在', () => {
    expect(declared(ADMIN_USER_ENDPOINTS, 'post', ADMIN_USER_ROUTES.create)[422]).toBe(HttpErrorSchema)
    expect(declared(ADMIN_USER_ENDPOINTS, 'post', ADMIN_USER_ROUTES.resetPassword)[404]).toBe(HttpErrorSchema)
    expect(declared(ORGANIZATION_ENDPOINTS, 'post', ORGANIZATION_ROUTES.base)[404]).toBe(HttpErrorSchema)
    expect(declared(ORGANIZATION_ENDPOINTS, 'post', ORGANIZATION_ROUTES.disable)[409]).toBeDefined()
    expect(declared(ORGANIZATION_ENDPOINTS, 'post', ORGANIZATION_ROUTES.enable)[409]).toBeDefined()
  })

  it('审计查询与导出的 503 在', () => {
    expect(declared(ADMIN_AUDIT_ENDPOINTS, 'get', ADMIN_AUDIT_ROUTES.query)[503]).toBe(HttpErrorSchema)
    expect(declared(ADMIN_AUDIT_ENDPOINTS, 'post', ADMIN_AUDIT_ROUTES.export)[503]).toBe(HttpErrorSchema)
  })
})

describe('RoleGrantBlockerSchema', () => {
  const affiliation = {
    kind: 'affiliation',
    loginName: '13900001111',
    organizationName: '越秀分局',
    affiliationId: 'aff-1',
    rootAffiliation: false,
    roleCodes: ['field-view'],
  }
  const taskforce = {
    kind: 'taskforce',
    loginName: '13900001111',
    taskforceId: 'tf-1',
    taskforceName: '专项行动专班',
    membershipId: 'member-1',
  }

  it('每条挡路项都带够解除它需要的标识', () => {
    expect(RoleGrantBlockerSchema.parse(affiliation)).toEqual(affiliation)
    expect(RoleGrantBlockerSchema.parse({ ...affiliation, rootAffiliation: true })).toMatchObject({
      rootAffiliation: true,
    })
    expect(RoleGrantBlockerSchema.parse(taskforce)).toEqual(taskforce)
  })

  it('缺标识的挡路项不合法：不能靠显示名或登录名去猜要解除哪一条', () => {
    expect(RoleGrantBlockerSchema.safeParse({ kind: 'affiliation', loginName: '13900001111' }).success).toBe(false)
    expect(
      RoleGrantBlockerSchema.safeParse({ kind: 'affiliation', loginName: 'x', organizationName: 'y' }).success,
    ).toBe(false)
    expect(RoleGrantBlockerSchema.safeParse({ kind: 'taskforce', loginName: '13900001111' }).success).toBe(false)
    expect(RoleGrantBlockerSchema.safeParse({ ...taskforce, membershipId: undefined }).success).toBe(false)
  })
})
