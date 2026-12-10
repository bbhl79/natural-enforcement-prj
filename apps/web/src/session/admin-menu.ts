// 管理菜单是当前用户权限点的投影（规格 §22）。没有对应权限点的项不出现。
import type { PermissionId } from '@ne/contracts'

export interface AdminMenuItem {
  path: string
  testId: string
  screenTestId: string
  anyOf: readonly PermissionId[]
  label: string
  description: string
  group: string
}

export const ADMIN_MENUS: readonly AdminMenuItem[] = [
  {
    path: '/admin/orgs',
    testId: 'menu-orgs',
    screenTestId: 'org-tree',
    anyOf: ['org:manage', 'org:read'],
    label: '组织架构',
    description: '维护组织树、停用与重新启用',
    group: '组织与权限',
  },
  {
    path: '/admin/users',
    testId: 'menu-users',
    screenTestId: 'user-list',
    anyOf: ['user:manage', 'user:read'],
    label: '用户管理',
    description: '管理用户状态、显示名与登录口令',
    group: '组织与权限',
  },
  {
    path: '/admin/roles',
    testId: 'menu-roles',
    screenTestId: 'role-list',
    anyOf: ['role:manage'],
    label: '角色管理',
    description: '维护自定义角色与权限点',
    group: '组织与权限',
  },
  {
    path: '/admin/grants',
    testId: 'menu-grants',
    screenTestId: 'grant-board',
    anyOf: ['grant:manage'],
    label: '授权看板',
    description: '配置组织归属、数据范围与角色授权',
    group: '组织与权限',
  },
  {
    path: '/admin/taskforces',
    testId: 'menu-taskforces',
    screenTestId: 'taskforce-list',
    anyOf: ['taskforce:manage'],
    label: '专班管理',
    description: '维护专班成员、触达范围与归档',
    group: '业务协同',
  },
  {
    path: '/admin/sessions',
    testId: 'menu-sessions',
    screenTestId: 'session-board',
    anyOf: ['session:revoke', 'lock:clear', 'mfa:unbind'],
    label: '会话管理',
    description: '查看在线会话、锁定与动态口令绑定',
    group: '安全审计',
  },
  {
    path: '/admin/audit',
    testId: 'menu-audit',
    screenTestId: 'audit-board',
    anyOf: ['audit:read', 'audit:export'],
    label: '审计查询',
    description: '检索与导出操作审计记录',
    group: '安全审计',
  },
]

export function visibleAdminMenus(permissions: readonly string[]): readonly AdminMenuItem[] {
  const held = new Set(permissions)
  return ADMIN_MENUS.filter((item) => item.anyOf.some((permission) => held.has(permission)))
}

export function adminMenuAt(path: string): AdminMenuItem | undefined {
  return ADMIN_MENUS.find((item) => item.path === path)
}