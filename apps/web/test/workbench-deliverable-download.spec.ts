// 成果下载纯函数与浏览器触发（#208 / WB-DELIV-05、SPEC §9.4）：
// - markdown → `.md`；table → `.csv`（UTF-8 带 BOM，正确转义逗号/引号/换行并带列头）；
// - 文件名 `成果名_vN_YYYYMMDD-HHmm.{md|csv}`（本地时间）；不提供 `.json`；
// - 下载内容与对应版本一致。
import { describe, expect, it, vi } from 'vitest'
import {
  buildDeliverableDownload,
  buildDeliverableEditingDownload,
  deliverableDownloadFileName,
  downloadDeliverableVersion,
  editingDeliverableDownloadFileName,
  escapeCsvCell,
  formatDownloadTimestamp,
} from '../src/workbench/deliverable-download.js'

// 用本地时间构造函数生成 ISO，使文件名时间戳断言不依赖测试运行所在时区。
const LOCAL_TIME_ISO = new Date(2026, 2, 7, 9, 5, 0).toISOString()
const OTHER_TIME_ISO = new Date(2026, 11, 16, 23, 59, 0).toISOString()

describe('成果下载文件名与时间格式', () => {
  it('本地时间格式化为 YYYYMMDD-HHmm；文件名 `成果名_vN_YYYYMMDD-HHmm.{md|csv}`', () => {
    expect(formatDownloadTimestamp(LOCAL_TIME_ISO)).toBe('20260307-0905')
    expect(formatDownloadTimestamp(OTHER_TIME_ISO)).toBe('20261216-2359')
    expect(deliverableDownloadFileName('核查材料', 3, LOCAL_TIME_ISO, 'markdown')).toBe(
      '核查材料_v3_20260307-0905.md',
    )
    expect(deliverableDownloadFileName('核查要点表', 1, OTHER_TIME_ISO, 'table')).toBe(
      '核查要点表_v1_20261216-2359.csv',
    )
    expect(deliverableDownloadFileName('核查材料', 2, LOCAL_TIME_ISO, 'markdown')).not.toMatch(
      /\.json$/,
    )
    expect(deliverableDownloadFileName('核查要点表', 2, LOCAL_TIME_ISO, 'table')).not.toMatch(
      /\.json$/,
    )
  })
})

describe('恢复出口：导出当前编辑内容（#214 / WB-DELIV-09）', () => {
  it('Markdown 编辑内容导出 .md；表格编辑内容导出带 BOM 的 .csv 且含列头与转义', async () => {
    expect(editingDeliverableDownloadFileName('核查材料', LOCAL_TIME_ISO, 'markdown')).toBe(
      '核查材料_编辑中_20260307-0905.md',
    )
    const markdown = buildDeliverableEditingDownload({
      title: '核查材料',
      content: { kind: 'markdown', markdown: '# 未保存编辑内容' },
      createdAt: LOCAL_TIME_ISO,
    })
    expect(markdown.fileName.endsWith('.md')).toBe(true)
    expect(markdown.text).toBe('# 未保存编辑内容')

    const table = buildDeliverableEditingDownload({
      title: '核查要点表',
      createdAt: OTHER_TIME_ISO,
      content: {
        kind: 'table',
        template: 'verification_points',
        rows: [{ id: 'r1', item: '用地审批,手续', finding: '已核实', remark: '备注' }],
      },
    })
    expect(table.fileName).toBe('核查要点表_编辑中_20261216-2359.csv')
    const bytes = new Uint8Array(await table.blob.arrayBuffer())
    expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf])
    const csv = new TextDecoder().decode(bytes.slice(3))
    expect(csv.split('\r\n')[0]).toBe('序号,核查事项,核查情况,备注')
    expect(csv).toContain('1,"用地审批,手续",已核实,备注')
  })
})

describe('成果下载内容与 CSV 转义、BOM', () => {
  it('Markdown 内容与对应版本一致，.md 文件不要求 BOM', async () => {
    const markdown = '# 核查材料\n\n## 结论\n\n经现场核查，情况属实。'
    const payload = buildDeliverableDownload({
      title: '核查材料',
      versionNumber: 2,
      createdAt: LOCAL_TIME_ISO,
      content: { kind: 'markdown', markdown },
    })
    expect(payload.fileName).toBe('核查材料_v2_20260307-0905.md')
    expect(payload.mimeType).toContain('text/markdown')
    expect(payload.text).toBe(markdown)
    const bytes = new Uint8Array(await payload.blob.arrayBuffer())
    expect(new TextDecoder().decode(bytes)).toBe(markdown)
  })

  it('table 生成带列头 CSV：序号/核查事项/核查情况/备注，转义逗号、引号、换行，UTF-8 带 BOM', async () => {
    const payload = buildDeliverableDownload({
      title: '核查要点表',
      versionNumber: 4,
      createdAt: OTHER_TIME_ISO,
      content: {
        kind: 'table',
        template: 'verification_points',
        rows: [
          {
            id: 'r1',
            item: '用地审批,手续',
            finding: '负责人称"已办理"',
            remark: '第一行\n第二行',
          },
          { id: 'r2', item: '现场核查', finding: '已完成', remark: '' },
        ],
      },
    })
    expect(payload.fileName).toBe('核查要点表_v4_20261216-2359.csv')
    expect(payload.mimeType).toContain('text/csv')
    // 文本首字符为 UTF-8 BOM
    expect(payload.text.charCodeAt(0)).toBe(0xfeff)
    const csv = payload.text.slice(1)
    const lines = csv.split('\r\n')
    expect(lines[0]).toBe('序号,核查事项,核查情况,备注')
    expect(csv).toContain('"用地审批,手续","负责人称""已办理""","第一行\n第二行"')
    expect(csv).toContain('1,"用地审批,手续","负责人称""已办理""","第一行\n第二行"')
    expect(csv).toContain('2,现场核查,已完成,')

    // 字节级 BOM：EF BB BF
    const bytes = new Uint8Array(await payload.blob.arrayBuffer())
    expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf])
    expect(new TextDecoder().decode(bytes.slice(3))).toBe(csv)

    expect(escapeCsvCell('普通')).toBe('普通')
    expect(escapeCsvCell('a,b')).toBe('"a,b"')
    expect(escapeCsvCell('a"b')).toBe('"a""b"')
    expect(escapeCsvCell('a\r\nb')).toBe('"a\r\nb"')
  })

  it('点击下载通过 Blob/URL.createObjectURL 触发浏览器保存文件名与内容', async () => {
    const blobs: Array<{ blob: Blob; fileName: string }> = []
    const clicks: Array<{ href: string; download: string }> = []
    const originalCreate = URL.createObjectURL
    const originalRevoke = URL.revokeObjectURL
    const originalClick = HTMLAnchorElement.prototype.click
    let createdHref = ''
    URL.createObjectURL = (blob: Blob | MediaSource) => {
      createdHref = `blob:deliverable-${blobs.length + 1}`
      if (blob instanceof Blob) blobs.push({ blob, fileName: '' })
      return createdHref
    }
    URL.revokeObjectURL = () => undefined
    HTMLAnchorElement.prototype.click = function click() {
      clicks.push({ href: this.href, download: this.download })
    }
    try {
      downloadDeliverableVersion({
        title: '核查要点表',
        versionNumber: 1,
        createdAt: LOCAL_TIME_ISO,
        content: {
          kind: 'table',
          template: 'verification_points',
          rows: [{ id: 'r1', item: '核查', finding: '已核实', remark: '' }],
        },
      })
    } finally {
      URL.createObjectURL = originalCreate
      URL.revokeObjectURL = originalRevoke
      HTMLAnchorElement.prototype.click = originalClick
    }
    expect(blobs).toHaveLength(1)
    expect(clicks).toEqual([
      { href: createdHref, download: '核查要点表_v1_20260307-0905.csv' },
    ])
    const bytes = new Uint8Array(await blobs[0]!.blob.arrayBuffer())
    expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf])
    expect(new TextDecoder().decode(bytes.slice(3))).toContain('1,核查,已核实,')
    expect(vi.isMockFunction(URL.createObjectURL)).toBe(false)
  })
})
