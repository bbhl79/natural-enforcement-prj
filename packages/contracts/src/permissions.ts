// 权限点目录与身份契约取值（规格 §2、§10）。
// 目录之外默认拒绝。标识稳定；中文名只用于展示。
// 管理端权限点不允许自定义角色选用。

export const PERMISSIONS = [
  {
    id: 'admin:enter',
    displayName: '进入管理后台',
    portal: 'admin',
    customRoleAllowed: false,
  },
  {
    id: 'org:manage',
    displayName: '管理组织',
    portal: 'admin',
    customRoleAllowed: false,
  },
  {
    id: 'user:manage',
    displayName: '管理用户',
    portal: 'admin',
    customRoleAllowed: false,
  },
  {
    id: 'user:read',
    displayName: '查看用户',
    portal: 'admin',
    customRoleAllowed: false,
  },
  {
    id: 'org:read',
    displayName: '查看组织',
    portal: 'admin',
    customRoleAllowed: false,
  },
  {
    id: 'role:manage',
    displayName: '管理角色',
    portal: 'admin',
    customRoleAllowed: false,
  },
  {
    id: 'grant:manage',
    displayName: '管理授权',
    portal: 'admin',
    customRoleAllowed: false,
  },
  {
    id: 'taskforce:manage',
    displayName: '管理专班',
    portal: 'admin',
    customRoleAllowed: false,
  },
  {
    id: 'session:revoke',
    displayName: '结束他人会话',
    portal: 'admin',
    customRoleAllowed: false,
  },
  {
    id: 'lock:clear',
    displayName: '提前解锁',
    portal: 'admin',
    customRoleAllowed: false,
  },
  {
    id: 'mfa:unbind',
    displayName: '解除双因素绑定',
    portal: 'admin',
    customRoleAllowed: false,
  },
  {
    id: 'audit:read',
    displayName: '查询审计',
    portal: 'admin',
    customRoleAllowed: false,
  },
  {
    id: 'audit:export',
    displayName: '导出审计',
    portal: 'admin',
    customRoleAllowed: false,
  },
  {
    id: 'business:enter',
    displayName: '进入一线业务',
    portal: 'business',
    customRoleAllowed: true,
  },
  {
    id: 'point:create',
    displayName: '建立点位',
    portal: 'business',
    customRoleAllowed: true,
  },
  {
    id: 'point:read',
    displayName: '查看点位',
    portal: 'business',
    customRoleAllowed: true,
  },
  {
    id: 'evidence:create',
    displayName: '建立证据',
    portal: 'business',
    customRoleAllowed: true,
  },
  {
    id: 'evidence:read',
    displayName: '查看证据',
    portal: 'business',
    customRoleAllowed: true,
  },
  {
    id: 'mark:assign',
    displayName: '改标记',
    portal: 'business',
    customRoleAllowed: true,
  },
] as const

export type PermissionId = (typeof PERMISSIONS)[number]['id']

export const DATA_SCOPES = ['all', 'subtree', 'org', 'self'] as const
export type DataScope = (typeof DATA_SCOPES)[number]

export const CLEARANCES = ['routine', 'restricted', 'controlled'] as const
export type Clearance = (typeof CLEARANCES)[number]

export const CATEGORIES = ['informant', 'clue', 'parcel'] as const
export type Category = (typeof CATEGORIES)[number]
