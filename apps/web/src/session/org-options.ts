// 组织选择项：按树层级缩进显示机构名，停用节点在名字后标注。
// 界面上不再出现组织标识本身；选择器与归属行都读名字。
import type { OrganizationNode } from '@ne/contracts'

export interface OrgOption {
  id: string
  label: string
}

export function orgOptions(organizations: readonly OrganizationNode[]): OrgOption[] {
  const byId = new Map(organizations.map((org) => [org.id, org]))
  const depthOf = (org: OrganizationNode, guard = new Set<string>()): number => {
    if (org.parentId === null || guard.has(org.id)) return 0
    const parent = byId.get(org.parentId)
    if (!parent) return 0
    guard.add(org.id)
    return 1 + depthOf(parent, guard)
  }
  return organizations.map((org) => ({
    id: org.id,
    label: `${'　'.repeat(depthOf(org))}${org.displayName}${org.enabled ? '' : '（已停用）'}`,
  }))
}

/** 找不到组织时退回标识，避免列表因为一次列表请求失败而空白。 */
export function orgName(organizations: readonly OrganizationNode[], id: string): string {
  return organizations.find((org) => org.id === id)?.displayName ?? id
}
