// 工作台演示种子（#196 规格 §5，情境 A–F 记录层）。
// 固定 UUID / 编号 / 时间戳全部从导出常量读取，测试不写魔法字符串；
// 种子构建器纯确定性：每次调用返回深拷贝，调用方修改互不影响。
// 工作区聚合（对话、成果）种子由后续工作区/对话/成果票沿用同一套固定常量补齐。
import {
  WORKBENCH_BOT_DELIVERABLE_NOTES,
  WORKBENCH_BOT_DELIVERABLE_TARGETS,
  WORKBENCH_BOT_DELIVERABLE_TEMPLATES,
} from '@ne/contracts'
import type {
  BotDefinition,
  BotId,
  CaseRecord,
  CaseWorkspace,
  ClueRecord,
  Conversation,
  ConversationMessage,
  Deliverable,
  DeliverableContent,
  DeliverableVersion,
  DemoActor,
  SupervisionRecord,
} from '@ne/contracts'
import type { WorkbenchRecordsData } from './records-store.js'
import type { WorkspaceData } from './workspace-store.js'

export const WORKBENCH_SEED_VERSION = 1

export const WORKBENCH_ACTOR_IDS = {
  supervisor: 'a0000000-0000-4000-8000-000000000001',
  handler1: 'a0000000-0000-4000-8000-000000000002',
  handler2: 'a0000000-0000-4000-8000-000000000003',
} as const

export const WORKBENCH_CLUE_IDS = {
  a: 'b0000000-0000-4000-8000-000000000001',
  b: 'b0000000-0000-4000-8000-000000000002',
  c: 'b0000000-0000-4000-8000-000000000003',
  d: 'b0000000-0000-4000-8000-000000000004',
  e: 'b0000000-0000-4000-8000-000000000005',
  f1: 'b0000000-0000-4000-8000-000000000006',
  f2: 'b0000000-0000-4000-8000-000000000007',
} as const

export const WORKBENCH_CASE_IDS = {
  e: 'c0000000-0000-4000-8000-000000000001',
} as const

export const WORKBENCH_WORKSPACE_IDS = {
  c: 'd0000000-0000-4000-8000-000000000001',
  d: 'd0000000-0000-4000-8000-000000000002',
  e: 'd0000000-0000-4000-8000-000000000003',
  f2: 'd0000000-0000-4000-8000-000000000004',
} as const

export const WORKBENCH_SUPERVISION_IDS = {
  d1: 'e0000000-0000-4000-8000-000000000001',
  d2: 'e0000000-0000-4000-8000-000000000002',
  e1: 'e0000000-0000-4000-8000-000000000003',
} as const

export const WORKBENCH_CONVERSATION_IDS = {
  c: {
    verification: 'f0000000-0000-4000-8000-000000000001',
    drafting: 'f0000000-0000-4000-8000-000000000002',
    regulation: 'f0000000-0000-4000-8000-000000000003',
  },
  d: {
    verification: 'f0000000-0000-4000-8000-000000000004',
    drafting: 'f0000000-0000-4000-8000-000000000005',
    regulation: 'f0000000-0000-4000-8000-000000000006',
  },
  e: {
    verification: 'f0000000-0000-4000-8000-000000000007',
    drafting: 'f0000000-0000-4000-8000-000000000008',
    regulation: 'f0000000-0000-4000-8000-000000000009',
  },
  f2: {
    verification: 'f0000000-0000-4000-8000-000000000010',
    drafting: 'f0000000-0000-4000-8000-000000000011',
    regulation: 'f0000000-0000-4000-8000-000000000012',
  },
} as const

/** 情境 D 对话固定常量（#204）：长历史 Bot 约 60 条固定消息 + 另一 Bot stopped/failed 各一。 */
export const WORKBENCH_SEED_D_LONG_HISTORY_BOT_ID: BotId = 'clue-verification'
export const WORKBENCH_SEED_D_AUX_BOT_ID: BotId = 'document-drafting'
export const WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_COUNT = 60
export const WORKBENCH_SEED_D_LONG_HISTORY_START_AT = '2026-03-04T00:00:00.000Z'
export const WORKBENCH_SEED_D_LONG_HISTORY_STEP_MS = 30 * 60 * 1000

export const WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_IDS: readonly string[] = Array.from(
  { length: WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_COUNT },
  (_, index) => `f3000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
)

export const WORKBENCH_SEED_D_LONG_HISTORY_TIMESTAMPS: readonly string[] = Array.from(
  { length: WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_COUNT },
  (_, index) =>
    new Date(
      Date.parse(WORKBENCH_SEED_D_LONG_HISTORY_START_AT) +
        index * WORKBENCH_SEED_D_LONG_HISTORY_STEP_MS,
    ).toISOString(),
)

export const WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS = {
  stoppedUser: 'f4000000-0000-4000-8000-000000000001',
  stoppedAssistant: 'f4000000-0000-4000-8000-000000000002',
  failedUser: 'f4000000-0000-4000-8000-000000000003',
  failedAssistant: 'f4000000-0000-4000-8000-000000000004',
} as const

export const WORKBENCH_SEED_D_DRAFTING_TIMESTAMPS = {
  stoppedUserAt: '2026-03-05T08:00:00.000Z',
  stoppedAssistantAt: '2026-03-05T08:01:00.000Z',
  failedUserAt: '2026-03-06T05:00:00.000Z',
  failedAssistantAt: '2026-03-06T05:01:00.000Z',
} as const

function buildSeedDLongHistoryMessages(): ConversationMessage[] {
  const conversationId = WORKBENCH_CONVERSATION_IDS.d.verification
  const workspaceId = WORKBENCH_WORKSPACE_IDS.d
  const messages: ConversationMessage[] = []
  const pairCount = WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_COUNT / 2
  for (let pair = 0; pair < pairCount; pair += 1) {
    const userIndex = pair * 2
    const assistantIndex = userIndex + 1
    const sequence = pair + 1
    messages.push({
      id: WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_IDS[userIndex]!,
      conversationId,
      workspaceId,
      botId: WORKBENCH_SEED_D_LONG_HISTORY_BOT_ID,
      role: 'user',
      content: `第 ${String(sequence).padStart(2, '0')} 轮：请补充核查第 ${sequence} 项要点。`,
      card: null,
      replyStatus: null,
      createdAt: WORKBENCH_SEED_D_LONG_HISTORY_TIMESTAMPS[userIndex]!,
      completedAt: null,
    })
    messages.push({
      id: WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_IDS[assistantIndex]!,
      conversationId,
      workspaceId,
      botId: WORKBENCH_SEED_D_LONG_HISTORY_BOT_ID,
      role: 'assistant',
      content: `已记录第 ${sequence} 项核查要点：核对用地审批手续、现场情况与图斑信息。`,
      card: null,
      replyStatus: 'completed',
      createdAt: WORKBENCH_SEED_D_LONG_HISTORY_TIMESTAMPS[assistantIndex]!,
      completedAt: WORKBENCH_SEED_D_LONG_HISTORY_TIMESTAMPS[assistantIndex]!,
    })
  }
  return messages
}

function buildSeedDDraftingMessages(): ConversationMessage[] {
  const conversationId = WORKBENCH_CONVERSATION_IDS.d.drafting
  const workspaceId = WORKBENCH_WORKSPACE_IDS.d
  const ids = WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS
  const times = WORKBENCH_SEED_D_DRAFTING_TIMESTAMPS
  return [
    {
      id: ids.stoppedUser,
      conversationId,
      workspaceId,
      botId: WORKBENCH_SEED_D_AUX_BOT_ID,
      role: 'user',
      content: '帮我起草一份核查情况报告',
      card: null,
      replyStatus: null,
      createdAt: times.stoppedUserAt,
      completedAt: null,
    },
    {
      id: ids.stoppedAssistant,
      conversationId,
      workspaceId,
      botId: WORKBENCH_SEED_D_AUX_BOT_ID,
      role: 'assistant',
      content: '核查情况报告草稿可按以下结构起草：\n一、线索来源与基本情况；\n二、核查经过与现场',
      card: null,
      replyStatus: 'stopped',
      createdAt: times.stoppedAssistantAt,
      completedAt: times.stoppedAssistantAt,
    },
    {
      id: ids.failedUser,
      conversationId,
      workspaceId,
      botId: WORKBENCH_SEED_D_AUX_BOT_ID,
      role: 'user',
      content: '立案呈批表需要写清哪些内容？',
      card: null,
      replyStatus: null,
      createdAt: times.failedUserAt,
      completedAt: null,
    },
    {
      id: ids.failedAssistant,
      conversationId,
      workspaceId,
      botId: WORKBENCH_SEED_D_AUX_BOT_ID,
      role: 'assistant',
      content: '《立案（不予立案）呈批表》草稿应写清：\n1. 案件线索来源与违法事实摘要；',
      card: null,
      replyStatus: 'failed',
      createdAt: times.failedAssistantAt,
      completedAt: times.failedAssistantAt,
    },
  ]
}

export const WORKBENCH_SEED_D_LONG_HISTORY_MESSAGES: readonly ConversationMessage[] =
  buildSeedDLongHistoryMessages()
export const WORKBENCH_SEED_D_DRAFTING_MESSAGES: readonly ConversationMessage[] =
  buildSeedDDraftingMessages()

export const WORKBENCH_DELIVERABLE_IDS = {
  c: { material: 'f1000000-0000-4000-8000-000000000001' },
  e: { material: 'f1000000-0000-4000-8000-000000000002' },
  f2: { material: 'f1000000-0000-4000-8000-000000000003' },
  d: {
    material: 'f1000000-0000-4000-8000-000000000004',
    points: 'f1000000-0000-4000-8000-000000000005',
    filingForm: 'f1000000-0000-4000-8000-000000000006',
  },
} as const

export const WORKBENCH_VERSION_IDS = {
  c: { materialV1: 'f2000000-0000-4000-8000-000000000001' },
  e: { materialV1: 'f2000000-0000-4000-8000-000000000002' },
  f2: { materialV1: 'f2000000-0000-4000-8000-000000000003' },
  d: {
    materialV1: 'f2000000-0000-4000-8000-000000000004',
    materialV2: 'f2000000-0000-4000-8000-000000000005',
    materialV3: 'f2000000-0000-4000-8000-000000000006',
    pointsV1: 'f2000000-0000-4000-8000-000000000007',
    pointsV2: 'f2000000-0000-4000-8000-000000000008',
    filingFormV1: 'f2000000-0000-4000-8000-000000000009',
    filingFormV2: 'f2000000-0000-4000-8000-000000000010',
  },
} as const

export const WORKBENCH_RECORD_NUMBERS = {
  clues: {
    a: 'XS-2026-0001',
    b: 'XS-2026-0002',
    c: 'XS-2026-0003',
    d: 'XS-2026-0004',
    e: 'XS-2026-0005',
    f1: 'XS-2026-0006',
    f2: 'XS-2026-0007',
  },
  cases: {
    e: 'AJ-2026-0001',
  },
} as const

export const WORKBENCH_SEED_TIMESTAMPS = {
  metaInitializedAt: '2026-12-01T00:00:00.000Z',
  aReceivedAt: '2026-03-01T02:00:00.000Z',
  aUpdatedAt: '2026-03-01T02:00:00.000Z',
  bReceivedAt: '2026-02-25T02:30:00.000Z',
  bUpdatedAt: '2026-03-03T03:00:00.000Z',
  cReceivedAt: '2026-03-02T01:00:00.000Z',
  cUpdatedAt: '2026-03-06T06:00:00.000Z',
  cWorkspaceCreatedAt: '2026-03-02T02:00:00.000Z',
  dReceivedAt: '2026-02-20T01:00:00.000Z',
  dUpdatedAt: '2026-03-06T06:00:00.000Z',
  dWorkspaceCreatedAt: '2026-02-20T02:00:00.000Z',
  dSupervision1At: '2026-03-04T03:00:00.000Z',
  dSupervision2At: '2026-03-06T06:00:00.000Z',
  eReceivedAt: '2026-02-18T01:00:00.000Z',
  eWorkspaceCreatedAt: '2026-02-18T02:00:00.000Z',
  eConvertedAt: '2026-03-08T04:00:00.000Z',
  eClueUpdatedAt: '2026-03-08T04:00:00.000Z',
  eCaseUpdatedAt: '2026-03-08T06:00:00.000Z',
  eSupervisionAt: '2026-03-08T06:00:00.000Z',
  f1ReceivedAt: '2026-02-15T01:00:00.000Z',
  f1UpdatedAt: '2026-02-27T07:00:00.000Z',
  f1ClosedAt: '2026-02-27T07:00:00.000Z',
  f2ReceivedAt: '2026-02-12T01:00:00.000Z',
  f2WorkspaceCreatedAt: '2026-02-12T02:00:00.000Z',
  f2UpdatedAt: '2026-03-10T05:00:00.000Z',
  f2ClosedAt: '2026-03-10T05:00:00.000Z',
  eInitialDeliverableAt: '2026-02-18T02:00:00.000Z',
  f2InitialDeliverableAt: '2026-02-12T02:00:00.000Z',
  dInitialDeliverableAt: '2026-02-20T02:10:00.000Z',
  dPointsV1At: '2026-02-22T03:00:00.000Z',
  dMaterialV2At: '2026-02-24T03:00:00.000Z',
  dFilingFormV1At: '2026-02-28T04:00:00.000Z',
  dMaterialV3At: '2026-03-01T05:00:00.000Z',
  dPointsV2At: '2026-03-03T04:00:00.000Z',
  dFilingFormV2At: '2026-03-05T04:00:00.000Z',
} as const

export const WORKBENCH_SEED_ACTORS = {
  supervisor: {
    id: WORKBENCH_ACTOR_IDS.supervisor,
    displayName: '林海涛',
    demoRole: 'supervisor',
  },
  handler1: {
    id: WORKBENCH_ACTOR_IDS.handler1,
    displayName: '周敏',
    demoRole: 'handler',
  },
  handler2: {
    id: WORKBENCH_ACTOR_IDS.handler2,
    displayName: '吴磊',
    demoRole: 'handler',
  },
} as const satisfies Record<string, DemoActor>

export const WORKBENCH_SEED_ACTOR_LIST: readonly DemoActor[] = [
  WORKBENCH_SEED_ACTORS.supervisor,
  WORKBENCH_SEED_ACTORS.handler1,
  WORKBENCH_SEED_ACTORS.handler2,
]

/**
 * 情境 D 未读基线（#205 / SPEC §5）：承办人周敏在长历史工作区的另一 Bot（文书起草辅助）
 * 有 1 条未读（对应预置 failed 回复）；stopped 不算未读。测试通过导出常量读取。
 */
export const WORKBENCH_SEED_D_UNREAD = {
  userId: WORKBENCH_ACTOR_IDS.handler1,
  workspaceId: WORKBENCH_WORKSPACE_IDS.d,
  botId: WORKBENCH_SEED_D_AUX_BOT_ID,
  count: 1,
  firstUnreadMessageId: WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS.failedAssistant,
  updatedAt: WORKBENCH_SEED_TIMESTAMPS.metaInitializedAt,
} as const

/** 演示身份缺省：主管 */
export const WORKBENCH_SEED_DEFAULT_ACTOR_ID = WORKBENCH_ACTOR_IDS.supervisor

export const WORKBENCH_SEED_BOTS: readonly BotDefinition[] = [
  {
    id: 'clue-verification',
    sortOrder: 1,
    name: '线索核查辅助',
    intro: '围绕线索核查要点、证据材料与现场情况，提供核查思路、材料清单与风险提示。',
    suggestedPrompts: [
      '这条线索需要重点核查哪些要点？',
      '现有材料还缺哪些证据？',
      '如何判断线索是否属实？',
    ],
  },
  {
    id: 'document-drafting',
    sortOrder: 2,
    name: '文书起草辅助',
    intro: '协助起草核查报告、立案呈批表等办案文书，只生成草稿供承办人核对修改。',
    suggestedPrompts: [
      '帮我起草一份核查情况报告',
      '立案呈批表需要写清哪些内容？',
      '如何归纳现场核查结论？',
    ],
  },
  {
    id: 'regulation-search',
    sortOrder: 3,
    name: '法规检索辅助',
    intro: '围绕土地、矿产、林业等执法事项检索法规依据与裁量要点，提示条文适用范围。',
    suggestedPrompts: [
      '违法占用耕地有哪些处罚依据？',
      '非法采砂涉及哪些法律法规？',
      '临时用地审批有哪些具体规定？',
    ],
  },
]

const T = WORKBENCH_SEED_TIMESTAMPS
const ID = WORKBENCH_ACTOR_IDS
const CLUE = WORKBENCH_CLUE_IDS
const CASE = WORKBENCH_CASE_IDS
const WS = WORKBENCH_WORKSPACE_IDS
const SUP = WORKBENCH_SUPERVISION_IDS
const NO = WORKBENCH_RECORD_NUMBERS

const seedClues: ClueRecord[] = [
  // 情境 A：未分派线索（仅主管可见）
  {
    id: CLUE.a,
    clueNo: NO.clues.a,
    title: '越秀区流花街道违法占用耕地建设厂房线索',
    source: 'satellite',
    sourceDetail: null,
    illegalType: '违法占用耕地',
    description:
      '卫片图斑 GZ-2026-03-0158 显示流花街道某地块新建钢结构厂房，占用耕地约 2.4 亩，现场核查时未提供用地审批手续。',
    region: '越秀区',
    status: 'unassigned',
    assigneeId: null,
    workspaceId: null,
    caseId: null,
    receivedAt: T.aReceivedAt,
    updatedAt: T.aUpdatedAt,
    revision: 1,
    closeReason: null,
    closeDisposition: null,
    closedAt: null,
    closedBy: null,
  },
  // 情境 B：已分派给办案人员周敏、尚未受理（无工作区；无 illegalType，列表来源回退「群众举报」）
  {
    id: CLUE.b,
    clueNo: NO.clues.b,
    title: '海珠区南洲街道居民反映夜间施工噪声扰民线索',
    source: 'public_report',
    sourceDetail: '12345 政务服务便民热线转办（工单号 440100-20260225-0187）',
    illegalType: null,
    description: '周边居民多次反映该工地夜间持续施工，产生较大噪声与扬尘，希望核实是否取得夜间施工许可。',
    region: '海珠区',
    status: 'assigned',
    assigneeId: ID.handler1,
    workspaceId: null,
    caseId: null,
    receivedAt: T.bReceivedAt,
    updatedAt: T.bUpdatedAt,
    revision: 2,
    closeReason: null,
    closeDisposition: null,
    closedAt: null,
    closedBy: null,
  },
  // 情境 C：核查中线索（已建工作区，绑定办案人员吴磊）
  {
    id: CLUE.c,
    clueNo: NO.clues.c,
    title: '白云区太和镇疑似非法开采砂石线索',
    source: 'patrol',
    sourceDetail: null,
    illegalType: '非法采矿',
    description: '巡查发现山地边缘有机械开挖痕迹及砂石堆放，疑似未经批准开采矿产资源，需进一步核查。',
    region: '白云区',
    status: 'verifying',
    assigneeId: ID.handler2,
    workspaceId: WS.c,
    caseId: null,
    receivedAt: T.cReceivedAt,
    updatedAt: T.cUpdatedAt,
    revision: 2,
    closeReason: null,
    closeDisposition: null,
    closedAt: null,
    closedBy: null,
  },
  // 情境 D：核查中长历史线索（多条督办记录，绑定办案人员周敏）
  {
    id: CLUE.d,
    clueNo: NO.clues.d,
    title: '黄埔区新龙镇违法占用林地建设堆场线索',
    source: 'satellite',
    sourceDetail: null,
    illegalType: '违法占用林地',
    description: '卫片图斑显示林地范围内新增硬化地面与堆场，历史图斑比对显示占用行为存在多年延续。',
    region: '黄埔区',
    status: 'verifying',
    assigneeId: ID.handler1,
    workspaceId: WS.d,
    caseId: null,
    receivedAt: T.dReceivedAt,
    updatedAt: T.dUpdatedAt,
    revision: 3,
    closeReason: null,
    closeDisposition: null,
    closedAt: null,
    closedBy: null,
  },
  // 情境 E：已转案线索（终态；列表不占行，案件行沿用同一工作区与来源信息）
  {
    id: CLUE.e,
    clueNo: NO.clues.e,
    title: '番禺区石碁镇非法采砂案线索',
    source: 'superior_assigned',
    sourceDetail: null,
    illegalType: '非法采砂',
    description: '上级交办群众举报线索，反映河道管理范围内夜间非法采砂，经核查后确认转案。',
    region: '番禺区',
    status: 'converted',
    assigneeId: ID.handler2,
    workspaceId: WS.e,
    caseId: CASE.e,
    receivedAt: T.eReceivedAt,
    updatedAt: T.eClueUpdatedAt,
    revision: 4,
    closeReason: null,
    closeDisposition: null,
    closedAt: null,
    closedBy: null,
  },
  // 情境 F1：已结案线索（未建工作区；重复线索并入其他线索）
  {
    id: CLUE.f1,
    clueNo: NO.clues.f1,
    title: '天河区棠下街道重复反映违法建设线索',
    source: 'public_report',
    sourceDetail: null,
    illegalType: '违法建设',
    description: '同一地点同类问题多次转办，经与既有线索编号比对属重复线索。',
    region: '天河区',
    status: 'closed',
    assigneeId: ID.handler2,
    workspaceId: null,
    caseId: null,
    receivedAt: T.f1ReceivedAt,
    updatedAt: T.f1UpdatedAt,
    revision: 3,
    closeReason: { kind: 'duplicate', note: null },
    closeDisposition: { kind: 'merged', detail: '并入 XS-2026-0003 线索并案核查' },
    closedAt: T.f1ClosedAt,
    closedBy: ID.supervisor,
  },
  // 情境 F2：核查中结案线索（有工作区只读；其他理由 + 转其他处理渠道）
  {
    id: CLUE.f2,
    clueNo: NO.clues.f2,
    title: '荔湾区东漖街道地块闲置核查线索',
    source: 'patrol',
    sourceDetail: null,
    illegalType: '土地闲置',
    description: '巡查发现已供地块长期未按约定动工开发，经现场核查与地类认定复核后办结。',
    region: '荔湾区',
    status: 'closed',
    assigneeId: ID.handler1,
    workspaceId: WS.f2,
    caseId: null,
    receivedAt: T.f2ReceivedAt,
    updatedAt: T.f2UpdatedAt,
    revision: 5,
    closeReason: {
      kind: 'other',
      note: '经现场核查及地类认定复核，图斑范围内未发现实质性违法行为，属历史遗留地类认定差异。',
    },
    closeDisposition: {
      kind: 'transferred',
      detail: '移交属地街道综合行政执法队纳入日常巡查。',
    },
    closedAt: T.f2ClosedAt,
    closedBy: ID.supervisor,
  },
]

const seedCases: CaseRecord[] = [
  // 情境 E：确认转案创建的唯一案件（沿用线索工作区；默认沿用原承办人吴磊）
  {
    id: CASE.e,
    caseNo: NO.cases.e,
    title: '番禺区石碁镇非法采砂案',
    sourceClueId: CLUE.e,
    sourceClueNo: NO.clues.e,
    workspaceId: WS.e,
    status: 'in_progress',
    assigneeId: ID.handler2,
    convertedAt: T.eConvertedAt,
    convertedBy: ID.supervisor,
    createdAt: T.eConvertedAt,
    updatedAt: T.eCaseUpdatedAt,
    revision: 2,
  },
]

const seedSupervisions: SupervisionRecord[] = [
  {
    id: SUP.d1,
    targetType: 'clue',
    targetId: CLUE.d,
    supervisorId: ID.supervisor,
    supervisorName: WORKBENCH_SEED_ACTORS.supervisor.displayName,
    requirement: '请补充核查该地块历年来地类变更与审批手续，形成核查要点表。',
    createdAt: T.dSupervision1At,
  },
  {
    id: SUP.d2,
    targetType: 'clue',
    targetId: CLUE.d,
    supervisorId: ID.supervisor,
    supervisorName: WORKBENCH_SEED_ACTORS.supervisor.displayName,
    requirement: '请同步核对现场照片与卫片图斑编号，必要时补充询问笔录。',
    createdAt: T.dSupervision2At,
  },
  {
    id: SUP.e1,
    targetType: 'case',
    targetId: CASE.e,
    supervisorId: ID.supervisor,
    supervisorName: WORKBENCH_SEED_ACTORS.supervisor.displayName,
    requirement: '转案后请继续完善立案呈批表草稿，注意区分转案与正式立案。',
    createdAt: T.eSupervisionAt,
  },
]

export const WORKBENCH_SEED_RECORDS: WorkbenchRecordsData = {
  actors: [...WORKBENCH_SEED_ACTOR_LIST],
  clues: seedClues,
  cases: seedCases,
  supervisions: seedSupervisions,
}

/** 纯确定性种子构建器：返回深拷贝，避免测试/调用方之间共享可变引用。 */
export function buildWorkbenchSeedRecords(): WorkbenchRecordsData {
  return structuredClone(WORKBENCH_SEED_RECORDS)
}

/** 受理时生成的初始「核查材料」Markdown 正文（确定性模板；仅演示用）。 */
export function buildInitialVerificationMaterialMarkdown(clue: {
  readonly clueNo: string
  readonly title: string
}): string {
  return [
    '# 核查材料',
    '',
    '## 线索基本情况',
    `- 线索编号：${clue.clueNo}`,
    `- 线索标题：${clue.title}`,
    '',
    '## 核查要点',
    '- 核查用地审批手续与权属来源',
    '- 核查现场情况与相关证据材料',
    '- 核查是否涉及其他违法行为',
    '',
    '## 核查结论',
    '（待补充）',
  ].join('\n')
}

function seedConversations(
  workspaceId: string,
  ids: { verification: string; drafting: string; regulation: string },
  createdAt: string,
): Conversation[] {
  const byBot: Record<string, string> = {
    'clue-verification': ids.verification,
    'document-drafting': ids.drafting,
    'regulation-search': ids.regulation,
  }
  return WORKBENCH_SEED_BOTS.map((bot) => ({
    id: byBot[bot.id] as string,
    workspaceId,
    botId: bot.id as BotId,
    createdAt,
    updatedAt: createdAt,
  }))
}

function seedInitialMaterial(input: {
  workspaceId: string
  deliverableId: string
  versionId: string
  clue: Pick<ClueRecord, 'clueNo' | 'title'>
  assigneeId: string
  assigneeName: string
  createdAt: string
}): { deliverable: Deliverable; version: DeliverableVersion } {
  return {
    deliverable: {
      id: input.deliverableId,
      workspaceId: input.workspaceId,
      title: '核查材料',
      kind: 'markdown',
      origin: 'seed',
      latestVersionId: input.versionId,
      latestVersionNumber: 1,
      createdAt: input.createdAt,
      updatedAt: input.createdAt,
      revision: 1,
    },
    version: {
      id: input.versionId,
      deliverableId: input.deliverableId,
      workspaceId: input.workspaceId,
      versionNumber: 1,
      note: '初始核查材料',
      content: {
        kind: 'markdown',
        markdown: buildInitialVerificationMaterialMarkdown(input.clue),
      },
      savedBy: {
        id: input.assigneeId,
        displayName: input.assigneeName,
        kind: 'user',
      },
      createdAt: input.createdAt,
    },
  }
}

const seedClueById = (id: string): ClueRecord => {
  const clue = seedClues.find((item) => item.id === id)
  if (!clue) throw new Error(`missing seeded clue ${id}`)
  return clue
}

function buildSeedWorkspace(input: {
  workspaceId: string
  workspace: CaseWorkspace
  conversationIds: { verification: string; drafting: string; regulation: string }
  messages?: ConversationMessage[]
  material?: {
    deliverableId: string
    versionId: string
    clue: ClueRecord
    savedById: string
    savedByName: string
    createdAt: string
  }
}): WorkspaceData {
  const conversations = seedConversations(
    input.workspaceId,
    input.conversationIds,
    input.workspace.createdAt,
  )
  const deliverables: Deliverable[] = []
  const versions: DeliverableVersion[] = []
  if (input.material) {
    const seeded = seedInitialMaterial({
      workspaceId: input.workspaceId,
      deliverableId: input.material.deliverableId,
      versionId: input.material.versionId,
      clue: input.material.clue,
      assigneeId: input.material.savedById,
      assigneeName: input.material.savedByName,
      createdAt: input.material.createdAt,
    })
    deliverables.push(seeded.deliverable)
    versions.push(seeded.version)
  }
  const messages: ConversationMessage[] = input.messages ? [...input.messages] : []
  if (messages.length > 0) {
    for (const conversation of conversations) {
      const ownMessages = messages
        .filter((message) => message.conversationId === conversation.id)
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
      const last = ownMessages[ownMessages.length - 1]
      if (last) conversation.updatedAt = last.createdAt
    }
  }
  return {
    workspace: input.workspace,
    conversations,
    messages,
    deliverables,
    versions,
  }
}

/** 情境 D 多成果与多版本种子（#209）：核查材料 3 版含恢复记录、核查要点表 2 版、立案呈批表草稿 2 版。 */
function buildSeedDMultiDeliverables(): {
  deliverables: Deliverable[]
  versions: DeliverableVersion[]
} {
  const materialV1Content: DeliverableContent = {
    kind: 'markdown',
    markdown: buildInitialVerificationMaterialMarkdown(seedClueD),
  }
  const materialV1: DeliverableVersion = {
    id: WORKBENCH_VERSION_IDS.d.materialV1,
    deliverableId: WORKBENCH_DELIVERABLE_IDS.d.material,
    workspaceId: WS.d,
    versionNumber: 1,
    note: '初始核查材料',
    content: materialV1Content,
    savedBy: {
      id: ID.handler1,
      displayName: WORKBENCH_SEED_ACTORS.handler1.displayName,
      kind: 'user',
    },
    createdAt: T.dInitialDeliverableAt,
  }
  const materialV2: DeliverableVersion = {
    id: WORKBENCH_VERSION_IDS.d.materialV2,
    deliverableId: WORKBENCH_DELIVERABLE_IDS.d.material,
    workspaceId: WS.d,
    versionNumber: 2,
    note: '补充现场核查记录',
    content: {
      kind: 'markdown',
      markdown: `${materialV1Content.markdown}\n\n## 补充核查记录\n- 已现场核对图斑范围与堆场位置。\n`,
    },
    savedBy: materialV1.savedBy,
    createdAt: T.dMaterialV2At,
  }
  const materialV3: DeliverableVersion = {
    id: WORKBENCH_VERSION_IDS.d.materialV3,
    deliverableId: WORKBENCH_DELIVERABLE_IDS.d.material,
    workspaceId: WS.d,
    versionNumber: 3,
    note: '恢复自 v1',
    content: materialV1Content,
    savedBy: materialV1.savedBy,
    createdAt: T.dMaterialV3At,
  }
  const material: Deliverable = {
    id: WORKBENCH_DELIVERABLE_IDS.d.material,
    workspaceId: WS.d,
    title: '核查材料',
    kind: 'markdown',
    origin: 'seed',
    latestVersionId: materialV3.id,
    latestVersionNumber: 3,
    createdAt: T.dInitialDeliverableAt,
    updatedAt: T.dMaterialV3At,
    revision: 3,
  }

  const verificationBotSavedBy = {
    id: 'clue-verification' as const,
    displayName: WORKBENCH_SEED_BOTS[0]!.name,
    kind: 'bot' as const,
  }
  const pointsV1: DeliverableVersion = {
    id: WORKBENCH_VERSION_IDS.d.pointsV1,
    deliverableId: WORKBENCH_DELIVERABLE_IDS.d.points,
    workspaceId: WS.d,
    versionNumber: 1,
    note: WORKBENCH_BOT_DELIVERABLE_NOTES.generate,
    content: structuredClone(
      WORKBENCH_BOT_DELIVERABLE_TEMPLATES.verificationPoints.generateContent,
    ),
    savedBy: verificationBotSavedBy,
    createdAt: T.dPointsV1At,
  }
  const pointsV2: DeliverableVersion = {
    id: WORKBENCH_VERSION_IDS.d.pointsV2,
    deliverableId: WORKBENCH_DELIVERABLE_IDS.d.points,
    workspaceId: WS.d,
    versionNumber: 2,
    note: WORKBENCH_BOT_DELIVERABLE_NOTES.update,
    content: structuredClone(
      WORKBENCH_BOT_DELIVERABLE_TEMPLATES.verificationPoints.updateContent,
    ),
    savedBy: verificationBotSavedBy,
    createdAt: T.dPointsV2At,
  }
  const points: Deliverable = {
    id: WORKBENCH_DELIVERABLE_IDS.d.points,
    workspaceId: WS.d,
    title: WORKBENCH_BOT_DELIVERABLE_TARGETS.verificationPoints.title,
    kind: 'table',
    origin: 'bot',
    latestVersionId: pointsV2.id,
    latestVersionNumber: 2,
    createdAt: T.dPointsV1At,
    updatedAt: T.dPointsV2At,
    revision: 2,
  }

  const draftingBotSavedBy = {
    id: 'document-drafting' as const,
    displayName: WORKBENCH_SEED_BOTS[1]!.name,
    kind: 'bot' as const,
  }
  const filingFormV1: DeliverableVersion = {
    id: WORKBENCH_VERSION_IDS.d.filingFormV1,
    deliverableId: WORKBENCH_DELIVERABLE_IDS.d.filingForm,
    workspaceId: WS.d,
    versionNumber: 1,
    note: WORKBENCH_BOT_DELIVERABLE_NOTES.generate,
    content: structuredClone(
      WORKBENCH_BOT_DELIVERABLE_TEMPLATES.filingForm.generateContent,
    ),
    savedBy: draftingBotSavedBy,
    createdAt: T.dFilingFormV1At,
  }
  const filingFormV2: DeliverableVersion = {
    id: WORKBENCH_VERSION_IDS.d.filingFormV2,
    deliverableId: WORKBENCH_DELIVERABLE_IDS.d.filingForm,
    workspaceId: WS.d,
    versionNumber: 2,
    note: WORKBENCH_BOT_DELIVERABLE_NOTES.update,
    content: structuredClone(
      WORKBENCH_BOT_DELIVERABLE_TEMPLATES.filingForm.updateContent,
    ),
    savedBy: draftingBotSavedBy,
    createdAt: T.dFilingFormV2At,
  }
  const filingForm: Deliverable = {
    id: WORKBENCH_DELIVERABLE_IDS.d.filingForm,
    workspaceId: WS.d,
    title: WORKBENCH_BOT_DELIVERABLE_TARGETS.filingForm.title,
    kind: 'markdown',
    origin: 'bot',
    latestVersionId: filingFormV2.id,
    latestVersionNumber: 2,
    createdAt: T.dFilingFormV1At,
    updatedAt: T.dFilingFormV2At,
    revision: 2,
  }

  return {
    deliverables: [material, points, filingForm],
    versions: [materialV1, materialV2, materialV3, pointsV1, pointsV2, filingFormV1, filingFormV2],
  }
}

const seedClueC = seedClueById(CLUE.c)
const seedClueD = seedClueById(CLUE.d)
const seedClueE = seedClueById(CLUE.e)
const seedClueF2 = seedClueById(CLUE.f2)

const seedWorkspaces: Record<string, WorkspaceData> = {
  [WS.c]: buildSeedWorkspace({
    workspaceId: WS.c,
    workspace: {
      id: WS.c,
      originClueId: CLUE.c,
      caseId: null,
      createdAt: T.cWorkspaceCreatedAt,
      updatedAt: seedClueC.updatedAt,
      revision: 1,
    },
    conversationIds: WORKBENCH_CONVERSATION_IDS.c,
    material: {
      deliverableId: WORKBENCH_DELIVERABLE_IDS.c.material,
      versionId: WORKBENCH_VERSION_IDS.c.materialV1,
      clue: seedClueC,
      savedById: ID.handler2,
      savedByName: WORKBENCH_SEED_ACTORS.handler2.displayName,
      createdAt: T.cWorkspaceCreatedAt,
    },
  }),
  // 情境 D：长历史综合工作区（约 60 条固定消息 + 另一 Bot stopped/failed 回复 + 多份多版本成果）
  [WS.d]: (() => {
    const workspace = buildSeedWorkspace({
      workspaceId: WS.d,
      workspace: {
        id: WS.d,
        originClueId: CLUE.d,
        caseId: null,
        createdAt: T.dWorkspaceCreatedAt,
        updatedAt: seedClueD.updatedAt,
        revision: 1,
      },
      conversationIds: WORKBENCH_CONVERSATION_IDS.d,
      messages: [...buildSeedDLongHistoryMessages(), ...buildSeedDDraftingMessages()],
    })
    const multi = buildSeedDMultiDeliverables()
    return {
      ...workspace,
      deliverables: multi.deliverables,
      versions: multi.versions,
    }
  })(),
  // 情境 E：已转案案件沿用同一工作区
  [WS.e]: buildSeedWorkspace({
    workspaceId: WS.e,
    workspace: {
      id: WS.e,
      originClueId: CLUE.e,
      caseId: CASE.e,
      createdAt: T.eWorkspaceCreatedAt,
      updatedAt: seedClueE.updatedAt,
      revision: 1,
    },
    conversationIds: WORKBENCH_CONVERSATION_IDS.e,
    material: {
      deliverableId: WORKBENCH_DELIVERABLE_IDS.e.material,
      versionId: WORKBENCH_VERSION_IDS.e.materialV1,
      clue: seedClueE,
      savedById: ID.handler2,
      savedByName: WORKBENCH_SEED_ACTORS.handler2.displayName,
      createdAt: T.eInitialDeliverableAt,
    },
  }),
  // 情境 F2：核查中结案的只读工作区
  [WS.f2]: buildSeedWorkspace({
    workspaceId: WS.f2,
    workspace: {
      id: WS.f2,
      originClueId: CLUE.f2,
      caseId: null,
      createdAt: T.f2WorkspaceCreatedAt,
      updatedAt: seedClueF2.updatedAt,
      revision: 1,
    },
    conversationIds: WORKBENCH_CONVERSATION_IDS.f2,
    material: {
      deliverableId: WORKBENCH_DELIVERABLE_IDS.f2.material,
      versionId: WORKBENCH_VERSION_IDS.f2.materialV1,
      clue: seedClueF2,
      savedById: ID.handler1,
      savedByName: WORKBENCH_SEED_ACTORS.handler1.displayName,
      createdAt: T.f2InitialDeliverableAt,
    },
  }),
}

/** 种子工作区骨架（固定 ID 与时间戳；测试与 bootstrap 读取同一份常量）。 */
export const WORKBENCH_SEED_WORKSPACES: Readonly<Record<string, WorkspaceData>> = seedWorkspaces

/** 纯确定性工作区种子构建器：返回深拷贝，避免测试/调用方之间共享可变引用。 */
export function buildWorkbenchSeedWorkspaces(): Record<string, WorkspaceData> {
  return structuredClone(seedWorkspaces)
}
