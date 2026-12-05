import type { CallerScope } from '@ne/contracts'

const FIRST_MENU: Record<string, string> = {
  sysadmin: '/admin/orgs',
  secadmin: '/admin/users',
  auditadmin: '/admin/audit',
}

export function adminLanding(scopes: readonly CallerScope[]): string | null {
  const codes = new Set(scopes.flatMap((scope) => scope.roles.map((role) => role.code)))
  for (const code of ['sysadmin', 'secadmin', 'auditadmin']) {
    const path = FIRST_MENU[code]
    if (path && codes.has(code)) return path
  }
  return null
}
