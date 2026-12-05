// 管理菜单是当前用户权限点的投影（规格 §22）。没有对应权限点的项不出现。
import type { PermissionId } from '@ne/contracts'

export interface AdminMenuItem {
  path: string
  testId: string
  screenTestId: string
  anyOf: readonly PermissionId[]
}

export const ADMIN_MENUS: readonly AdminMenuItem[] = [
  { path: '/admin/orgs', testId: 'menu-orgs', screenTestId: 'org-tree', anyOf: ['org:manage', 'org:read'] },
  { path: '/admin/users', testId: 'menu-users', screenTestId: 'user-list', anyOf: ['user:manage', 'user:read'] },
  { path: '/admin/roles', testId: 'menu-roles', screenTestId: 'role-list', anyOf: ['role:manage'] },
  { path: '/admin/grants', testId: 'menu-grants', screenTestId: 'grant-board', anyOf: ['grant:manage'] },
  {
    path: '/admin/taskforces',
    testId: 'menu-taskforces',
    screenTestId: 'taskforce-list',
    anyOf: ['taskforce:manage'],
  },
  {
    path: '/admin/sessions',
    testId: 'menu-sessions',
    screenTestId: 'session-board',
    anyOf: ['session:revoke', 'lock:clear', 'mfa:unbind'],
  },
  {
    path: '/admin/audit',
    testId: 'menu-audit',
    screenTestId: 'audit-board',
    anyOf: ['audit:read', 'audit:export'],
  },
]

export function visibleAdminMenus(permissions: readonly string[]): readonly AdminMenuItem[] {
  const held = new Set(permissions)
  return ADMIN_MENUS.filter((item) => item.anyOf.some((permission) => held.has(permission)))
}

export function adminMenuAt(path: string): AdminMenuItem | undefined {
  return ADMIN_MENUS.find((item) => item.path === path)
}
