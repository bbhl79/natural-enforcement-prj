// 工作区 / 案件 / 受理与对话/成果实体契约（#203 / SPEC §4、§8、§9）。
import { describe, expect, it } from 'vitest'
import {
  AcceptClueRequestSchema,
  CaseDetailSchema,
  ConversationGenerationStatusSchema,
  ConversationMessageSchema,
  ConversationSchema,
  DeliverableContentSchema,
  DeliverableDraftSchema,
  DeliverablePanelStateSchema,
  DeliverableSchema,
  DeliverableSummarySchema,
  DeliverableVersionSchema,
  WORKBENCH_API_ROUTES,
  WORKBENCH_ENDPOINTS,
  WorkbenchCaseParamsSchema,
  WorkbenchWorkspaceParamsSchema,
  WorkspaceDetailSchema,
  workbenchClueAcceptApiPath,
} from './workbench.js'
import { HttpErrorSchema, ValidationErrorSchema } from './http-errors.js'

const ID = {
  supervisor: 'a0000000-0000-4000-8000-000000000001',
  handler: 'a0000000-0000-4000-8000-000000000002',
  clue: 'b0000000-0000-4000-8000-000000000001',
  case: 'c0000000-0000-4000-8000-000000000001',
  workspace: 'd0000000-0000-4000-8000-000000000001',
  conversation: 'f0000000-0000-4000-8000-000000000001',
  message: 'f0000000-0000-4000-8000-000000000002',
  deliverable: 'f0000000-0000-4000-8000-000000000003',
  version: 'f0000000-0000-4000-8000-000000000004',
  row: 'f0000000-0000-4000-8000-000000000005',
} as const

const NOW = '2026-03-01T02:00:00.000Z'

const validCase = {
  id: ID.case,
  caseNo: 'AJ-2026-0001',
  title: '越秀区流花街道违法占用耕地案',
  sourceClueId: ID.clue,
  sourceClueNo: 'XS-2026-0001',
  workspaceId: ID.workspace,
  status: 'in_progress' as const,
  assigneeId: ID.handler,
  convertedAt: NOW,
  convertedBy: ID.supervisor,
  createdAt: NOW,
  updatedAt: NOW,
  revision: 1,
}

const validWorkspace = {
  id: ID.workspace,
  originClueId: ID.clue,
  caseId: null,
  createdAt: NOW,
  updatedAt: NOW,
  revision: 1,
}

const validSourceClue = {
  id: ID.clue,
  clueNo: 'XS-2026-0001',
  title: '越秀区流花街道违法占用耕地线索',
  status: 'verifying' as const,
  source: 'satellite' as const,
  assigneeId: ID.handler,
  workspaceId: ID.workspace,
  caseId: null,
}

const validConversation = {
  id: ID.conversation,
  workspaceId: ID.workspace,
  botId: 'clue-verification' as const,
  createdAt: NOW,
  updatedAt: NOW,
}

const validMessage = {
  id: ID.message,
  conversationId: ID.conversation,
  workspaceId: ID.workspace,
  botId: 'clue-verification' as const,
  role: 'user' as const,
  content: '需要核查哪些要点？',
  card: null,
  replyStatus: null,
  createdAt: NOW,
  completedAt: null,
}

const validMarkdown = { kind: 'markdown' as const, markdown: '# 核查材料\n\n内容' }
const validTable = {
  kind: 'table' as const,
  template: 'verification_points' as const,
  rows: [{ id: ID.row, item: '用地审批手续', finding: '未提供', remark: '' }],
}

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
  content: validMarkdown,
  savedBy: { id: ID.handler, displayName: '周敏', kind: 'user' as const },
  createdAt: NOW,
}

describe('受理线索契约', () => {
  it('AcceptClueRequestSchema 只接收 expectedRevision，拒绝未知字段', () => {
    expect(AcceptClueRequestSchema.parse({ expectedRevision: 2 })).toEqual({ expectedRevision: 2 })
    expect(AcceptClueRequestSchema.safeParse({}).success).toBe(false)
    expect(AcceptClueRequestSchema.safeParse({ expectedRevision: 0 }).success).toBe(false)
    expect(AcceptClueRequestSchema.safeParse({ expectedRevision: 2, assigneeId: ID.handler }).success).toBe(false)
    expect(workbenchClueAcceptApiPath('clue 1')).toBe('/api/workbench/clues/clue%201/accept')
    expect(WorkbenchWorkspaceParamsSchema.parse({ workspaceId: ID.workspace })).toEqual({ workspaceId: ID.workspace })
    expect(WorkbenchWorkspaceParamsSchema.safeParse({ workspaceId: '' }).success).toBe(false)
    expect(WorkbenchCaseParamsSchema.parse({ caseId: ID.case })).toEqual({ caseId: ID.case })
    expect(WorkbenchCaseParamsSchema.safeParse({ caseId: '' }).success).toBe(false)
  })

  it('WORKBENCH_ENDPOINTS 登记 accept、case 与 workspace 端点', () => {
    const accept = WORKBENCH_ENDPOINTS.find(
      (ep) => ep.method === 'post' && ep.path === WORKBENCH_API_ROUTES.clueAccept,
    )
    expect(accept?.requestBody).toBe(AcceptClueRequestSchema)
    expect(accept?.pathParams).toBeDefined()
    expect(accept?.responses[400]).toBe(ValidationErrorSchema)
    expect(accept?.responses[403]).toBeDefined()
    expect(accept?.responses[404]).toBeDefined()
    expect(accept?.responses[409]).toBeDefined()
    expect(accept?.responses[401]).toBe(HttpErrorSchema)

    const caseDetail = WORKBENCH_ENDPOINTS.find(
      (ep) => ep.method === 'get' && ep.path === WORKBENCH_API_ROUTES.case,
    )
    expect(caseDetail?.responses[200]).toBe(CaseDetailSchema)
    expect(caseDetail?.responses[404]).toBeDefined()

    const workspace = WORKBENCH_ENDPOINTS.find(
      (ep) => ep.method === 'get' && ep.path === WORKBENCH_API_ROUTES.workspace,
    )
    expect(workspace?.responses[200]).toBe(WorkspaceDetailSchema)
    expect(workspace?.responses[404]).toBeDefined()
  })
})

describe('对话与消息实体契约', () => {
  it('生成状态固定 4 值；Conversation 严格校验', () => {
    expect(ConversationGenerationStatusSchema.options).toEqual(['idle', 'streaming', 'stopped', 'failed'])
    expect(ConversationSchema.parse(validConversation)).toEqual(validConversation)
    expect(ConversationSchema.safeParse({ ...validConversation, botId: 'other' }).success).toBe(false)
    expect(ConversationSchema.safeParse({ ...validConversation, extra: true }).success).toBe(false)
  })

  it('ConversationMessage：用户消息 replyStatus 恒为 null；助手消息允许卡片与生成状态', () => {
    expect(ConversationMessageSchema.parse(validMessage)).toEqual(validMessage)
    expect(
      ConversationMessageSchema.safeParse({ ...validMessage, replyStatus: 'streaming' }).success,
    ).toBe(false)
    const assistant = {
      ...validMessage,
      id: ID.deliverable,
      role: 'assistant' as const,
      content: '已生成核查材料',
      replyStatus: 'completed' as const,
      completedAt: NOW,
      card: {
        type: 'deliverable_ready' as const,
        deliverableId: ID.deliverable,
        deliverableTitle: '核查材料',
        versionId: ID.version,
        versionNumber: 1,
      },
    }
    expect(ConversationMessageSchema.parse(assistant)).toEqual(assistant)
    expect(
      ConversationMessageSchema.safeParse({ ...assistant, replyStatus: 'bogus' }).success,
    ).toBe(false)
    expect(
      ConversationMessageSchema.safeParse({
        ...assistant,
        card: { ...assistant.card, versionNumber: 0 },
      }).success,
    ).toBe(false)
  })
})

describe('成果与版本实体契约', () => {
  it('DeliverableContent 是按 kind 判别的联合：Markdown 或固定列核查要点表', () => {
    expect(DeliverableContentSchema.parse(validMarkdown)).toEqual(validMarkdown)
    expect(DeliverableContentSchema.parse(validTable)).toEqual(validTable)
    expect(DeliverableContentSchema.safeParse({ ...validTable, template: 'other' }).success).toBe(false)
    expect(DeliverableContentSchema.safeParse({ ...validMarkdown, extra: 1 }).success).toBe(false)
    expect(
      DeliverableContentSchema.safeParse({
        ...validTable,
        rows: Array.from({ length: 101 }, () => validTable.rows[0]),
      }).success,
    ).toBe(false)
    expect(
      DeliverableContentSchema.safeParse({
        ...validTable,
        rows: [{ ...validTable.rows[0], item: 'x'.repeat(501) }],
      }).success,
    ).toBe(false)
    expect(
      DeliverableContentSchema.safeParse({ kind: 'markdown', markdown: 1 }).success,
    ).toBe(false)
  })

  it('Deliverable / DeliverableVersion / DeliverableDraft / DeliverablePanelState 严格校验', () => {
    expect(DeliverableSchema.parse(validDeliverable)).toEqual(validDeliverable)
    expect(DeliverableSchema.safeParse({ ...validDeliverable, title: '' }).success).toBe(false)
    expect(DeliverableSchema.safeParse({ ...validDeliverable, title: 'x'.repeat(51) }).success).toBe(false)
    expect(DeliverableSchema.safeParse({ ...validDeliverable, origin: 'other' }).success).toBe(false)
    expect(
      DeliverableSchema.safeParse({ ...validDeliverable, latestVersionId: null, latestVersionNumber: 0 })
        .success,
    ).toBe(true)
    expect(
      DeliverableSchema.safeParse({ ...validDeliverable, latestVersionId: null, latestVersionNumber: 1 })
        .success,
    ).toBe(false)
    expect(
      DeliverableSchema.safeParse({ ...validDeliverable, latestVersionId: ID.version, latestVersionNumber: 0 })
        .success,
    ).toBe(false)

    expect(DeliverableVersionSchema.parse(validVersion)).toEqual(validVersion)
    expect(DeliverableVersionSchema.safeParse({ ...validVersion, versionNumber: 0 }).success).toBe(false)
    expect(DeliverableVersionSchema.safeParse({ ...validVersion, note: 'x'.repeat(101) }).success).toBe(false)
    expect(
      DeliverableVersionSchema.safeParse({
        ...validVersion,
        savedBy: { id: 'clue-verification', displayName: '线索核查辅助', kind: 'bot' },
      }).success,
    ).toBe(true)

    const draft = {
      workspaceId: ID.workspace,
      deliverableId: ID.deliverable,
      baseVersionId: ID.version,
      baseVersionNumber: 1,
      content: validMarkdown,
      updatedAt: NOW,
    }
    expect(DeliverableDraftSchema.parse(draft)).toEqual(draft)
    expect(DeliverableDraftSchema.safeParse({ ...draft, baseVersionId: null }).success).toBe(true)
    expect(DeliverableDraftSchema.safeParse({ ...draft, baseVersionNumber: -1 }).success).toBe(false)

    expect(DeliverablePanelStateSchema.parse({ isOpen: false, selectedDeliverableId: null })).toEqual({
      isOpen: false,
      selectedDeliverableId: null,
    })
    expect(
      DeliverablePanelStateSchema.parse({ isOpen: true, selectedDeliverableId: ID.deliverable }),
    ).toEqual({ isOpen: true, selectedDeliverableId: ID.deliverable })
    expect(DeliverablePanelStateSchema.safeParse({ isOpen: true }).success).toBe(false)
  })

  it('DeliverableSummary 含最新版本标识/版本号、更新时间与 corrupted 标记', () => {
    const summary = {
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
      corrupted: false,
    }
    expect(DeliverableSummarySchema.parse(summary)).toEqual(summary)
    expect(DeliverableSummarySchema.safeParse({ ...summary, corrupted: true }).success).toBe(true)
    expect(DeliverableSummarySchema.safeParse({ ...summary, corrupted: undefined }).success).toBe(false)
  })
})

describe('工作区详情与案件详情契约', () => {
  it('CaseDetail 携带来源线索摘要、workspaceId 与 accessMode', () => {
    const detail = { ...validCase, sourceClue: validSourceClue, accessMode: 'editable' as const }
    expect(CaseDetailSchema.parse(detail)).toEqual(detail)
    expect(CaseDetailSchema.safeParse({ ...detail, sourceClue: undefined }).success).toBe(false)
    expect(CaseDetailSchema.safeParse({ ...detail, accessMode: 'write' }).success).toBe(false)
    expect(CaseDetailSchema.safeParse({ ...detail, extra: 1 }).success).toBe(false)
  })

  it('WorkspaceDetail 返回三栏骨架：workspace、record、sourceClue、workspaceId、accessMode、3 个对话摘要与成果摘要', () => {
    const detail = {
      workspaceId: ID.workspace,
      workspace: validWorkspace,
      record: {
        recordType: 'clue' as const,
        id: ID.clue,
        recordNo: 'XS-2026-0001',
        title: '越秀区流花街道违法占用耕地线索',
        status: 'verifying' as const,
        assigneeId: ID.handler,
        workspaceId: ID.workspace,
        sourceClue: validSourceClue,
        updatedAt: NOW,
        revision: 2,
      },
      sourceClue: validSourceClue,
      accessMode: 'editable' as const,
      conversations: [
        {
          id: ID.conversation,
          workspaceId: ID.workspace,
          botId: 'clue-verification' as const,
          generationStatus: 'idle' as const,
          messageCount: 0,
          lastMessageAt: null,
          updatedAt: NOW,
        },
      ],
      deliverables: [
        {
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
          corrupted: false,
        },
      ],
    }
    expect(WorkspaceDetailSchema.parse(detail)).toEqual(detail)
    expect(WorkspaceDetailSchema.safeParse({ ...detail, accessMode: 'rw' }).success).toBe(false)
    expect(WorkspaceDetailSchema.safeParse({ ...detail, extra: 1 }).success).toBe(false)
  })
})
