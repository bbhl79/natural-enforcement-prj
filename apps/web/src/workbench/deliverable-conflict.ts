// 成果多标签冲突与权限优先文案/规则（#215 / SPEC §9.8、WB-DELIV-10、WB-ACTION-11）：
// - 其他标签更新提示固定文案；
// - 冲突另存版本说明自动附注「基于 vM 编辑，冲突另存」，并受版本说明 100 字上限约束；
// - 权限（被转派走或线索结案）优先于版本冲突的统一提示文案。
import { DELIVERABLE_VERSION_NOTE_MAX } from '@ne/contracts'

export const PERMISSION_PRIORITY_MESSAGE = '你已不是当前承办人或记录已只读'

export function formatExternalVersionUpdateNotice(
  latestVersionNumber: number,
  baseVersionNumber: number,
): string {
  return `该成果已在其他标签页更新至 v${latestVersionNumber}（你当前基于 v${baseVersionNumber} 编辑）`
}

export function conflictSaveNoteSuffix(baseVersionNumber: number): string {
  return `基于 v${baseVersionNumber} 编辑，冲突另存`
}

/** 用户说明非空时以分号连接附注；超长时只截断用户说明部分，保证附注完整可检索。 */
export function buildConflictSaveNote(userNote: string, baseVersionNumber: number): string {
  const suffix = conflictSaveNoteSuffix(baseVersionNumber)
  const trimmed = userNote.trim()
  if (trimmed.length === 0) return suffix
  const separator = '；'
  const available = DELIVERABLE_VERSION_NOTE_MAX - suffix.length - separator.length
  if (available <= 0) return suffix.slice(0, DELIVERABLE_VERSION_NOTE_MAX)
  const prefix = trimmed.length > available ? trimmed.slice(0, available) : trimmed
  return `${prefix}${separator}${suffix}`
}
