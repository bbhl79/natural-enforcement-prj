// 成果契约与端点（#206 / SPEC §4、§9）：新建 / 读取 / 重命名 / 保存版本 / 版本列表。
import { describe, expect, it } from 'vitest'
import {
  DELIVERABLE_KIND_LABELS,
  DELIVERABLE_TABLE_CELL_MAX,
  DELIVERABLE_TABLE_ROW_MAX,
  DELIVERABLE_TITLE_MAX,
  DELIVERABLE_VERSION_LIMIT,
  DELIVERABLE_VERSION_NOTE_MAX,
  CreateDeliverableRequestSchema,
  DeliverableDetailSchema,
  DeliverableSummaryListSchema,
  DeliverableVersionListSchema,
  RenameDeliverableRequestSchema,
  SaveDeliverableVersionRequestSchema,
  VersionConflictErrorSchema,
  WORKBENCH_API_ROUTES,
  WORKBENCH_ENDPOINTS,
  WorkbenchDeliverableParamsSchema,
  WorkbenchErrorSchema,
  validateDeliverableContent,
} from './workbench.js'
import { HttpErrorSchema, ValidationErrorSchema } from './http-errors.js'

const ID = {
  supervisor: 'a0000000-0000-4000-8000-000000000001',
  handler: 'a0000000-0000-4000-8000-000000000002',
  workspace: 'd0000000-0000-4000-8000-000000000001',
  deliverable: 'f1000000-0000-4000-8000-000000000001',
  version: 'f2000000-0000-4000-8000-000000000001',
  version2: 'f2000000-0000-4000-8000-000000000002',
  row: 'row-1',
} as const

const NOW = '2026-03-01T02:00:00.000Z'

const validDeliverable = {
  id: ID.deliverable,
  workspaceId: ID.workspace,
  title: '核查材料',
  kind: 'markdown' as const,
  origin: 'seed' as const,
  latestVersionId: ID.version,
  latestVersionNumber: 1,
  createdAt: NOW,
  updatedAt: NOW,
  revision: 1,
}

const validVersion = {
  id: ID.version,
  deliverableId: ID.deliverable,
  workspaceId: ID.workspace,
  versionNumber: 1,
  note: '初始核查材料',
  content: { kind: 'markdown' as const, markdown: '# 核查材料\n\n内容' },
  savedBy: { id: ID.handler, displayName: '周敏', kind: 'user' as const },
  createdAt: NOW,
}

const validTable = {
  kind: 'table' as const,
  template: 'verification_points' as const,
  rows: [{ id: ID.row, item: '用地审批手续', finding: '未提供', remark: '' }],
}

describe('成果请求契约', () => {
  it('新建成果：标题去空白后 1–50 字，类型仅 markdown / table，拒绝未知字段', () => {
    expect(CreateDeliverableRequestSchema.parse({ title: '核查要点表', kind: 'table' })).toEqual({
      title: '核查要点表',
      kind: 'table',
    })
    expect(CreateDeliverableRequestSchema.parse({ title: ' 新成果 ', kind: 'markdown' }).title).toBe(
      ' 新成果 ',
    )
    expect(
      CreateDeliverableRequestSchema.safeParse({ title: 'x'.repeat(DELIVERABLE_TITLE_MAX), kind: 'markdown' })
        .success,
    ).toBe(true)
    expect(
      CreateDeliverableRequestSchema.safeParse({
        title: ` ${'x'.repeat(DELIVERABLE_TITLE_MAX)} `,
        kind: 'markdown',
      }).success,
    ).toBe(true)
    expect(
      CreateDeliverableRequestSchema.safeParse({ title: ` ${'x'.repeat(DELIVERABLE_TITLE_MAX + 1)} `, kind: 'markdown' })
        .success,
    ).toBe(false)
    expect(CreateDeliverableRequestSchema.safeParse({ title: '   ', kind: 'markdown' }).success).toBe(false)
    expect(CreateDeliverableRequestSchema.safeParse({ title: '', kind: 'markdown' }).success).toBe(false)
    expect(CreateDeliverableRequestSchema.safeParse({ title: '标题', kind: 'doc' }).success).toBe(false)
    expect(CreateDeliverableRequestSchema.safeParse({ title: '标题', kind: 'markdown', extra: 1 }).success).toBe(false)
    expect(CreateDeliverableRequestSchema.safeParse({ kind: 'markdown' }).success).toBe(false)
  })

  it('重命名：只改标题，必须携带 expectedRevision 且严格校验', () => {
    expect(RenameDeliverableRequestSchema.parse({ title: '核查材料（修订）', expectedRevision: 2 })).toEqual({
      title: '核查材料（修订）',
      expectedRevision: 2,
    })
    expect(RenameDeliverableRequestSchema.safeParse({ title: '标题', expectedRevision: 0 }).success).toBe(false)
    expect(RenameDeliverableRequestSchema.safeParse({ title: '标题' }).success).toBe(false)
    expect(RenameDeliverableRequestSchema.safeParse({ title: '  ', expectedRevision: 1 }).success).toBe(false)
    expect(
      RenameDeliverableRequestSchema.safeParse({ title: '标题', expectedRevision: 1, kind: 'markdown' }).success,
    ).toBe(false)
  })

  it('保存版本：baseVersionId 可空（0 版首次保存），版本说明 ≤100，内容按类型校验非空', () => {
    const markdownContent = { kind: 'markdown' as const, markdown: '## 核查情况\n\n已核实现场。' }
    expect(
      SaveDeliverableVersionRequestSchema.parse({
        baseVersionId: null,
        content: markdownContent,
        expectedRevision: 1,
      }),
    ).toEqual({ baseVersionId: null, content: markdownContent, expectedRevision: 1 })
    expect(
      SaveDeliverableVersionRequestSchema.parse({
        baseVersionId: ID.version,
        content: validTable,
        note: '补充核查要点',
        expectedRevision: 2,
      }),
    ).toEqual({
      baseVersionId: ID.version,
      content: validTable,
      note: '补充核查要点',
      expectedRevision: 2,
    })
    expect(
      SaveDeliverableVersionRequestSchema.safeParse({
        baseVersionId: null,
        content: markdownContent,
        note: 'x'.repeat(DELIVERABLE_VERSION_NOTE_MAX),
        expectedRevision: 1,
      }).success,
    ).toBe(true)
    expect(
      SaveDeliverableVersionRequestSchema.safeParse({
        baseVersionId: null,
        content: markdownContent,
        note: 'x'.repeat(DELIVERABLE_VERSION_NOTE_MAX + 1),
        expectedRevision: 1,
      }).success,
    ).toBe(false)
    expect(
      SaveDeliverableVersionRequestSchema.safeParse({
        baseVersionId: 'not-uuid',
        content: markdownContent,
        expectedRevision: 1,
      }).success,
    ).toBe(false)
    expect(
      SaveDeliverableVersionRequestSchema.safeParse({
        baseVersionId: null,
        content: markdownContent,
        expectedRevision: 0,
      }).success,
    ).toBe(false)
    expect(
      SaveDeliverableVersionRequestSchema.safeParse({
        baseVersionId: null,
        content: markdownContent,
        expectedRevision: 1,
        extra: true,
      }).success,
    ).toBe(false)

    // 空正文 / 纯空白不可保存
    expect(
      SaveDeliverableVersionRequestSchema.safeParse({
        baseVersionId: null,
        content: { kind: 'markdown', markdown: '   \n\t' },
        expectedRevision: 1,
      }).success,
    ).toBe(false)
    // 表格至少 1 行且至少 1 个非序号单元格去空白后非空
    expect(
      SaveDeliverableVersionRequestSchema.safeParse({
        baseVersionId: null,
        content: { kind: 'table', template: 'verification_points', rows: [] },
        expectedRevision: 1,
      }).success,
    ).toBe(false)
    expect(
      SaveDeliverableVersionRequestSchema.safeParse({
        baseVersionId: null,
        content: {
          kind: 'table',
          template: 'verification_points',
          rows: [
            { id: 'r1', item: '  ', finding: '', remark: '' },
            { id: 'r2', item: '', finding: '\n', remark: ' ' },
          ],
        },
        expectedRevision: 1,
      }).success,
    ).toBe(false)
    expect(
      SaveDeliverableVersionRequestSchema.safeParse({
        baseVersionId: null,
        content: {
          kind: 'table',
          template: 'verification_points',
          rows: [
            { id: 'r1', item: '', finding: '', remark: '' },
            { id: 'r2', item: '', finding: '已核实', remark: '' },
          ],
        },
        expectedRevision: 1,
      }).success,
    ).toBe(true)
  })

  it('validateDeliverableContent 返回可读原因，合法内容返回 null', () => {
    expect(validateDeliverableContent({ kind: 'markdown', markdown: ' ' })).toMatch(/正文/)
    expect(validateDeliverableContent({ kind: 'markdown', markdown: '内容' })).toBeNull()
    expect(
      validateDeliverableContent({ kind: 'table', template: 'verification_points', rows: [] }),
    ).toMatch(/至少/)
    expect(validateDeliverableContent(validTable)).toBeNull()
  })

  it('核查要点表单元格 ≤500 字、单表 ≤100 行：超限给出可读原因，边界值允许', () => {
    const rows = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        id: `r${index + 1}`,
        item: '核查事项',
        finding: '',
        remark: '',
      }))
    expect(
      validateDeliverableContent({
        kind: 'table',
        template: 'verification_points',
        rows: rows(DELIVERABLE_TABLE_ROW_MAX),
      }),
    ).toBeNull()
    expect(
      validateDeliverableContent({
        kind: 'table',
        template: 'verification_points',
        rows: rows(DELIVERABLE_TABLE_ROW_MAX + 1),
      }),
    ).toMatch(/100/)
    expect(
      validateDeliverableContent({
        kind: 'table',
        template: 'verification_points',
        rows: [
          {
            id: 'r1',
            item: 'x'.repeat(DELIVERABLE_TABLE_CELL_MAX),
            finding: '',
            remark: '',
          },
        ],
      }),
    ).toBeNull()
    expect(
      validateDeliverableContent({
        kind: 'table',
        template: 'verification_points',
        rows: [
          {
            id: 'r1',
            item: '',
            finding: 'x'.repeat(DELIVERABLE_TABLE_CELL_MAX + 1),
            remark: '',
          },
        ],
      }),
    ).toMatch(/500/)
    // 保存请求 schema 同样拒绝超限内容
    expect(
      SaveDeliverableVersionRequestSchema.safeParse({
        baseVersionId: null,
        content: {
          kind: 'table',
          template: 'verification_points',
          rows: rows(DELIVERABLE_TABLE_ROW_MAX + 1),
        },
        expectedRevision: 1,
      }).success,
    ).toBe(false)
    expect(
      SaveDeliverableVersionRequestSchema.safeParse({
        baseVersionId: null,
        content: {
          kind: 'table',
          template: 'verification_points',
          rows: [
            {
              id: 'r1',
              item: 'x'.repeat(DELIVERABLE_TABLE_CELL_MAX + 1),
              finding: '',
              remark: '',
            },
          ],
        },
        expectedRevision: 1,
      }).success,
    ).toBe(false)
  })
})

describe('成果详情与列表契约', () => {
  it('DeliverableDetail 携带最新版本、版本数与 corrupted 标记；最新版本必须与最新版本标识一致', () => {
    const detail = {
      ...validDeliverable,
      latestVersion: validVersion,
      versionCount: 1,
      corrupted: false,
    }
    expect(DeliverableDetailSchema.parse(detail)).toEqual(detail)
    const zeroVersion = {
      ...validDeliverable,
      latestVersionId: null,
      latestVersionNumber: 0,
      latestVersion: null,
      versionCount: 0,
      corrupted: false,
    }
    expect(DeliverableDetailSchema.parse(zeroVersion)).toEqual(zeroVersion)
    expect(DeliverableDetailSchema.safeParse({ ...detail, versionCount: -1 }).success).toBe(false)
    expect(DeliverableDetailSchema.safeParse({ ...detail, corrupted: undefined }).success).toBe(false)
    expect(DeliverableDetailSchema.safeParse({ ...detail, extra: 1 }).success).toBe(false)
    expect(
      DeliverableDetailSchema.safeParse({
        ...detail,
        latestVersion: { ...validVersion, id: ID.version2 },
      }).success,
    ).toBe(false)
    expect(
      DeliverableDetailSchema.safeParse({
        ...detail,
        latestVersion: { ...validVersion, deliverableId: ID.workspace },
      }).success,
    ).toBe(false)
    // 损坏成果可不携带损坏正文
    expect(
      DeliverableDetailSchema.safeParse({
        ...validDeliverable,
        latestVersion: null,
        versionCount: 1,
        corrupted: true,
      }).success,
    ).toBe(true)
  })

  it('列表响应 schema 与参数 schema 严格校验', () => {
    const summary = {
      ...validDeliverable,
      corrupted: false,
    }
    expect(DeliverableSummaryListSchema.parse([summary])).toEqual([summary])
    expect(DeliverableVersionListSchema.parse([validVersion])).toEqual([validVersion])
    expect(WorkbenchDeliverableParamsSchema.parse({ deliverableId: ID.deliverable })).toEqual({
      deliverableId: ID.deliverable,
    })
    expect(WorkbenchDeliverableParamsSchema.safeParse({ deliverableId: '' }).success).toBe(false)
    expect(
      WorkbenchDeliverableParamsSchema.safeParse({ deliverableId: ID.deliverable, extra: 1 }).success,
    ).toBe(false)
  })

  it('版本冲突 409 可携带最新版本标识/版本号（含 0 版与 null 标识）；常量固定', () => {
    expect(DELIVERABLE_VERSION_LIMIT).toBe(50)
    expect(DELIVERABLE_KIND_LABELS).toEqual({ markdown: '文档', table: '表格' })
    expect(
      VersionConflictErrorSchema.parse({
        statusCode: 409,
        code: 'VERSION_CONFLICT',
        message: '基准版本已落后',
        latestVersionId: ID.version,
        latestVersionNumber: 2,
      }).latestVersionNumber,
    ).toBe(2)
    expect(
      VersionConflictErrorSchema.parse({
        statusCode: 409,
        code: 'VERSION_CONFLICT',
        message: '基准版本已落后',
        latestVersionId: null,
        latestVersionNumber: 0,
      }).latestVersionNumber,
    ).toBe(0)
  })
})

describe('成果端点注册', () => {
  function endpoint(method: string, path: string) {
    return WORKBENCH_ENDPOINTS.find((item) => item.method === method && item.path === path)
  }

  it('登记工作区成果列表/新建、成果读取/重命名、版本列表/保存并声明契约', () => {
    const list = endpoint('get', WORKBENCH_API_ROUTES.workspaceDeliverables)
    expect(list?.responses[200]).toBe(DeliverableSummaryListSchema)
    expect(list?.pathParams).toBeDefined()

    const create = endpoint('post', WORKBENCH_API_ROUTES.workspaceDeliverables)
    expect(create?.requestBody).toBe(CreateDeliverableRequestSchema)
    expect(create?.responses[201]).toBeDefined()
    expect(create?.responses[400]).toBe(ValidationErrorSchema)
    expect(create?.responses[403]).toBe(WorkbenchErrorSchema)

    const detail = endpoint('get', WORKBENCH_API_ROUTES.deliverable)
    expect(detail?.responses[200]).toBe(DeliverableDetailSchema)
    expect(detail?.responses[404]).toBe(WorkbenchErrorSchema)

    const rename = endpoint('patch', WORKBENCH_API_ROUTES.deliverable)
    expect(rename?.requestBody).toBe(RenameDeliverableRequestSchema)
    expect(rename?.responses[409]).toBeDefined()
    expect(rename?.responses[403]).toBe(WorkbenchErrorSchema)

    const versions = endpoint('get', WORKBENCH_API_ROUTES.deliverableVersions)
    expect(versions?.responses[200]).toBe(DeliverableVersionListSchema)

    const save = endpoint('post', WORKBENCH_API_ROUTES.deliverableVersions)
    expect(save?.requestBody).toBe(SaveDeliverableVersionRequestSchema)
    expect(save?.responses[201]).toBeDefined()
    expect(save?.responses[409]).toBeDefined()
    expect(save?.responses[404]).toBe(WorkbenchErrorSchema)

    for (const ep of [list, create, detail, rename, versions, save]) {
      expect(ep).toBeDefined()
      expect(ep?.bearer).toBe(true)
      expect(ep?.responses[401]).toBe(HttpErrorSchema)
    }
  })
})
