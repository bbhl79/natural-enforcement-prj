// 成果下载（#208 / SPEC §9.4、WB-DELIV-05）：
// - markdown 下载 `.md`（原始 Markdown 正文）；table 下载 `.csv`（UTF-8 带 BOM、带列头并转义）；
// - 文件名 `成果名_vN_YYYYMMDD-HHmm.{md|csv}`（本地时间）；不提供 `.json` 导出；
// - 纯构建函数与浏览器触发分离，便于组件/集成测试断言内容与 BOM。
import type { DeliverableContent, DeliverableKind, DeliverableTableContent } from '@ne/contracts'

export interface DeliverableDownloadSource {
  readonly title: string
  readonly versionNumber: number
  readonly createdAt: string
  readonly content: DeliverableContent
}

export interface DeliverableDownloadPayload {
  readonly fileName: string
  readonly mimeType: string
  /** 实际写入文件的文本；table 已包含 UTF-8 BOM 字符。 */
  readonly text: string
  readonly blob: Blob
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/** 文件名时间戳：本地时间 `YYYYMMDD-HHmm`。 */
export function formatDownloadTimestamp(iso: string): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return '00000000-0000'
  return (
    `${at.getFullYear()}${pad2(at.getMonth() + 1)}${pad2(at.getDate())}-` +
    `${pad2(at.getHours())}${pad2(at.getMinutes())}`
  )
}

function sanitizeFileNameTitle(title: string): string {
  const cleaned = title.trim().replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
  return cleaned.length > 0 ? cleaned : '成果'
}

function extensionOf(kind: DeliverableKind): 'md' | 'csv' {
  return kind === 'table' ? 'csv' : 'md'
}

/** `成果名_vN_YYYYMMDD-HHmm.{md|csv}` */
export function deliverableDownloadFileName(
  title: string,
  versionNumber: number,
  createdAt: string,
  kind: DeliverableKind,
): string {
  return `${sanitizeFileNameTitle(title)}_v${versionNumber}_${formatDownloadTimestamp(createdAt)}.${extensionOf(kind)}`
}

/** RFC4180 单元格转义：含逗号、引号、换行时加双引号，内部引号翻倍。 */
export function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`
  return value
}

/** 核查要点表 CSV：列头固定「序号 / 核查事项 / 核查情况 / 备注」，序号按行序自动生成。 */
export function buildTableCsv(content: DeliverableTableContent): string {
  const lines: string[] = [['序号', '核查事项', '核查情况', '备注'].map(escapeCsvCell).join(',')]
  content.rows.forEach((row, index) => {
    lines.push(
      [String(index + 1), row.item, row.finding, row.remark].map(escapeCsvCell).join(','),
    )
  })
  return lines.join('\r\n')
}

export function buildDeliverableDownload(
  source: DeliverableDownloadSource,
): DeliverableDownloadPayload {
  const kind = source.content.kind
  const fileName = deliverableDownloadFileName(
    source.title,
    source.versionNumber,
    source.createdAt,
    kind,
  )
  if (source.content.kind === 'table') {
    const csv = buildTableCsv(source.content)
    const text = String.fromCharCode(0xfeff) + csv
    const mimeType = 'text/csv;charset=utf-8'
    return { fileName, mimeType, text, blob: new Blob([text], { type: mimeType }) }
  }
  const text = source.content.markdown
  const mimeType = 'text/markdown;charset=utf-8'
  return { fileName, mimeType, text, blob: new Blob([text], { type: mimeType }) }
}

/** 通过临时 Blob URL 触发浏览器下载；只读用户同样可用。 */
export function downloadDeliverableVersion(source: DeliverableDownloadSource): void {
  triggerBlobDownload(buildDeliverableDownload(source))
}

function triggerBlobDownload(payload: DeliverableDownloadPayload): void {
  const href = URL.createObjectURL(payload.blob)
  const anchor = document.createElement('a')
  anchor.href = href
  anchor.download = payload.fileName
  anchor.click()
  URL.revokeObjectURL(href)
}

export interface DeliverableEditingDownloadSource {
  readonly title: string
  readonly content: DeliverableContent
  readonly createdAt: string
}

/** 恢复出口「导出当前编辑内容」文件名：`成果名_编辑中_YYYYMMDD-HHmm.{md|csv}`。 */
export function editingDeliverableDownloadFileName(
  title: string,
  createdAt: string,
  kind: DeliverableKind,
): string {
  return `${sanitizeFileNameTitle(title)}_编辑中_${formatDownloadTimestamp(createdAt)}.${extensionOf(kind)}`
}

/**
 * 导出当前内存编辑内容（未保存草稿也可导出）：
 * markdown → `.md` 原始文本；table → 带 BOM 的 `.csv`（同版本下载格式）。
 */
export function buildDeliverableEditingDownload(
  source: DeliverableEditingDownloadSource,
): DeliverableDownloadPayload {
  const kind = source.content.kind
  const fileName = editingDeliverableDownloadFileName(source.title, source.createdAt, kind)
  if (source.content.kind === 'table') {
    const csv = buildTableCsv(source.content)
    const text = String.fromCharCode(0xfeff) + csv
    const mimeType = 'text/csv;charset=utf-8'
    return { fileName, mimeType, text, blob: new Blob([text], { type: mimeType }) }
  }
  const text = source.content.markdown
  const mimeType = 'text/markdown;charset=utf-8'
  return { fileName, mimeType, text, blob: new Blob([text], { type: mimeType }) }
}

/** 恢复出口：触发「导出当前编辑内容」下载（不依赖已保存版本与本地存储）。 */
export function downloadDeliverableEditingContent(
  source: DeliverableEditingDownloadSource,
): void {
  triggerBlobDownload(buildDeliverableEditingDownload(source))
}
