// 数据范围与作用域的显示名。界面不显示范围代码和作用域标识，只显示组织名与范围含义。
import type { CallerScope, DataScope } from '@ne/contracts'

const DATA_SCOPE_LABELS: Record<DataScope, string> = {
  all: '全部组织',
  subtree: '本级及下级',
  org: '仅本级',
  self: '仅本人',
}

export function dataScopeLabel(scope: DataScope | null): string {
  return scope === null ? '不套用数据范围' : DATA_SCOPE_LABELS[scope]
}

export function scopeLabel(scope: CallerScope): string {
  const names = scope.orgs.map((org) => org.displayName)
  const range = dataScopeLabel(scope.dataScope)
  if (names.length === 0) return range
  // 根组织下的全部范围会带出十几个组织名，逐个列出既读不完也撑宽选择器。
  if (names.length > 2) return `${names[0]}等 ${names.length} 个组织（${range}）`
  return `${names.join('、')}（${range}）`
}
