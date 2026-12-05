// 免问窗口清单（规格 §17）。窗口守卫和之后的管理写接口共用这一份。
import type { PermissionId } from '@ne/contracts'

export const STEP_UP_REQUIRED = 'STEP_UP_REQUIRED'
export const STEP_UP_MS = 5 * 60 * 1000

export const STEP_UP_OPERATIONS = [
  { id: 'role.grant', permission: 'grant:manage' },
  { id: 'admin-role.revoke', permission: 'grant:manage' },
  { id: 'data-scope.widen', permission: 'grant:manage' },
  { id: 'custom-role.permissions', permission: 'role:manage' },
  { id: 'custom-role.disable', permission: 'role:manage' },
  { id: 'user.enable', permission: 'user:manage' },
  { id: 'organization.enable', permission: 'org:manage' },
  { id: 'password.reset', permission: 'user:manage' },
  { id: 'mfa.unbind', permission: 'mfa:unbind' },
  { id: 'lock.clear', permission: 'lock:clear' },
  { id: 'user.disable', permission: 'user:manage' },
  { id: 'organization.disable', permission: 'org:manage' },
  { id: 'session.revoke-all', permission: 'session:revoke' },
  { id: 'taskforce.archive', permission: 'taskforce:manage' },
  { id: 'audit.export', permission: 'audit:export' },
  { id: 'taskforce.org-add', permission: 'taskforce:manage' },
] as const satisfies readonly { id: string; permission: PermissionId }[]

export type StepUpOperation = (typeof STEP_UP_OPERATIONS)[number]['id']

export function stepUpPermission(operation: string): PermissionId | null {
  return STEP_UP_OPERATIONS.find((item) => item.id === operation)?.permission ?? null
}
