// 权限点目录与身份契约取值（规格 §2、§10）。
// 目录之外默认拒绝。标识稳定；中文名只用于展示。
// 阶段 3 先进入契约的是 mark:assign。管理写权限点和 taskforce 不在这一票。

export const PERMISSIONS = [
  {
    id: 'admin:enter',
    displayName: '进入管理后台',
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
