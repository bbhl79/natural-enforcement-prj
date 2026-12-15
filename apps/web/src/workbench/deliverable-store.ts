// 成果领域纯辅助（#206 / SPEC §9）：
// 空白模板、内容比较、最新版本读取与版本计数；供前端面板、草稿与演示 API 共用。
import {
  DELIVERABLE_VERSION_LIMIT,
  type Deliverable,
  type DeliverableContent,
  type DeliverableDetail,
  type DeliverableKind,
  type DeliverableVersion,
} from '@ne/contracts'

/** 新建 0 版成果或损坏回退使用的空白模板（不入库，首次显式保存才生成版本）。 */
export function blankDeliverableContent(kind: DeliverableKind): DeliverableContent {
  if (kind === 'table') {
    return { kind: 'table', template: 'verification_points', rows: [] }
  }
  return { kind: 'markdown', markdown: '' }
}

/** 内容是否完全相同（用于零改动判断；按字段比较，不依赖对象键顺序）。 */
export function deliverableContentEquals(a: DeliverableContent, b: DeliverableContent): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === 'markdown' && b.kind === 'markdown') {
    return a.markdown === b.markdown
  }
  if (a.kind === 'table' && b.kind === 'table') {
    if (a.template !== b.template) return false
    if (a.rows.length !== b.rows.length) return false
    return a.rows.every((row, index) => {
      const other = b.rows[index]
      if (!other) return false
      return (
        row.id === other.id &&
        row.item === other.item &&
        row.finding === other.finding &&
        row.remark === other.remark
      )
    })
  }
  return false
}

/** 成果当前已保存正文：恒等于最新已保存版本内容；0 版时返回空白模板（仅编辑初值，不视为已保存数据）。 */
export function savedDeliverableContent(detail: DeliverableDetail): DeliverableContent {
  return detail.latestVersion?.content ?? blankDeliverableContent(detail.kind)
}

export function deliverableVersionsOf(
  deliverableId: string,
  versions: readonly DeliverableVersion[],
): DeliverableVersion[] {
  return versions
    .filter((version) => version.deliverableId === deliverableId)
    .sort((a, b) => a.versionNumber - b.versionNumber)
}

export function latestDeliverableVersionOf(
  deliverable: Pick<Deliverable, 'id' | 'latestVersionId' | 'latestVersionNumber'>,
  versions: readonly DeliverableVersion[],
): DeliverableVersion | null {
  if (deliverable.latestVersionNumber <= 0 || deliverable.latestVersionId === null) return null
  return (
    versions.find(
      (version) =>
        version.id === deliverable.latestVersionId &&
        version.deliverableId === deliverable.id &&
        version.versionNumber === deliverable.latestVersionNumber,
    ) ?? null
  )
}

export function canAppendDeliverableVersion(versionCount: number): boolean {
  return versionCount < DELIVERABLE_VERSION_LIMIT
}
