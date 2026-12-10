// 改标记控件的显隐（规格 §22）。只看页面已经选中的那一份作用域。
// 同一个角色既持有 mark:assign，许可又盖住记录的当前标记，控件才出现。
import type { CallerScope, SecurityMark } from '@ne/contracts'

const CLEARANCE_RANK = { routine: 0, restricted: 1, controlled: 2 } as const

export function canAssignMark(scope: CallerScope | undefined, mark: SecurityMark): boolean {
  if (!scope) return false
  return scope.roles.some((role) => {
    if (!role.permissions.includes('mark:assign')) return false
    if (CLEARANCE_RANK[role.clearance] < CLEARANCE_RANK[mark.clearance]) return false
    if (mark.categories.length === 0) return true
    return mark.categories.every((category) => role.categories.includes(category))
  })
}
