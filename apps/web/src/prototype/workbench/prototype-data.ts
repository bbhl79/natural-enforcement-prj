// PROTOTYPE(#188) — 一次性合成数据，仅用于布局与交互评审，勿合入 dev。
// 术语与状态严格承接 #186 / #187 / #189 / #190：
// - 线索 ClueRecord / 案件 CaseRecord / 工作区 CaseWorkspace / 对话 Conversation / 成果 Deliverable
// - 界面统一用「结案」「转案」「呈批表」，不用「已关闭」「办结」「审批表」「核查报告」「会话」。
import type { StatusTone } from '../../ui/StatusTag.js'

export type ActorId = 'supervisor-own' | 'supervisor-other' | 'handler'
export type BotId = 'bot-check' | 'bot-doc' | 'bot-law'
export type RecordKind = 'clue' | 'case'
export type RecordStatus =
  | 'unassigned'
  | 'assigned'
  | 'verifying'
  | 'converted'
  | 'closed'
  | 'in_progress'
export type GenerationStatus = 'idle' | 'streaming' | 'stopped' | 'failed'
export type DeliverableKind = 'markdown' | 'table'
export type ScenarioId =
  | 'default'
  | 'empty'
  | 'long-history'
  | 'streaming'
  | 'failed'
  | 'readonly-supervisor'
  | 'closed'
  | 'storage-error'

export interface DemoActor {
  id: ActorId
  userId: string
  name: string
  roleLabel: string
  isSupervisor: boolean
}

export const DEMO_ACTORS: readonly DemoActor[] = [
  { id: 'supervisor-own', userId: 'u-sup', name: '周正坤', roleLabel: '主管 · 本人承办', isSupervisor: true },
  { id: 'supervisor-other', userId: 'u-sup', name: '周正坤', roleLabel: '主管 · 看他人承办（只读）', isSupervisor: true },
  { id: 'handler', userId: 'u-han', name: '林晓芸', roleLabel: '办案人员 · 林晓芸', isSupervisor: false },
]

export interface BotDefinition {
  id: BotId
  name: string
  shortName: string
  duty: string
  suggestions: readonly [string, string, string]
}

export const BOTS: readonly BotDefinition[] = [
  {
    id: 'bot-check',
    name: '线索核查辅助',
    shortName: '核查',
    duty: '梳理线索要点、核对现场核查事项，生成核查材料与核查要点表。',
    suggestions: ['请梳理这条线索的核查重点', '对照核查要点表列出待核实事项', '生成一份核查材料初稿'],
  },
  {
    id: 'bot-doc',
    name: '文书起草辅助',
    shortName: '文书',
    duty: '依据已保存核查材料起草《立案（不予立案）呈批表》等文书草稿。',
    suggestions: ['根据核查材料起草呈批表草稿', '检查呈批表草稿的事实表述', '把核查情况整理成表格'],
  },
  {
    id: 'bot-law',
    name: '法规检索辅助',
    shortName: '法规',
    duty: '检索《自然资源违法行为立案查处工作规程（试行）》等法规条款依据。',
    suggestions: ['立案查处的核查时限是怎么规定的？', '非法占用农用地适用哪些条款？', '转案与正式立案有什么区别？'],
  },
]

export const RECORD_STATUS_META: Record<RecordStatus, { label: string; tone: StatusTone }> = {
  unassigned: { label: '未分派', tone: 'warning' },
  assigned: { label: '已分派', tone: 'neutral' },
  verifying: { label: '核查中', tone: 'brand' },
  converted: { label: '已转案', tone: 'success' },
  closed: { label: '结案', tone: 'neutral' },
  in_progress: { label: '办理中', tone: 'brand' },
}

export interface WorkbenchRecord {
  id: string
  code: string
  kind: RecordKind
  title: string
  status: RecordStatus
  source: string
  region: string
  description: string
  assigneeId: string | null
  assigneeName: string | null
  workspaceId: string | null
  sourceClueId?: string
  sourceClueCode?: string
  supervision?: string
  updatedAt: string
}

export interface ConversationMessage {
  id: string
  role: 'user' | 'bot'
  text: string
  status?: GenerationStatus
  deliverableId?: string
  time: string
}

export interface ConversationState {
  botId: BotId
  messages: ConversationMessage[]
  earlierMessages: ConversationMessage[]
  loadedEarlier: boolean
  status: GenerationStatus
  draft: string
  unread: number
}

export interface DeliverableVersion {
  version: number
  savedAt: string
  savedBy: string
  note: string
  content: string
}

export interface Deliverable {
  id: string
  title: string
  kind: DeliverableKind
  createdAt: string
  updatedAt: string
  corrupted?: boolean
  versions: DeliverableVersion[]
  draft: string | null
  draftBaseVersion: number | null
  storageFailed?: boolean
  botUpdatedNotice?: string
}

export interface WorkspaceState {
  id: string
  recordId: string
  readOnlyTrace?: boolean
  bots: Record<BotId, ConversationState>
  deliverables: Deliverable[]
  selectedDeliverableId: string | null
  panelOpen: boolean
}

export interface PrototypeState {
  actor: DemoActor
  scenario: ScenarioId
  records: WorkbenchRecord[]
  workspaces: Record<string, WorkspaceState>
  selectedBotByWorkspace: Record<string, BotId>
  lastViewedRecordId: string | null
  listQuery: string
}

const CHECK_REPLIES = [
  '已核对线索描述：现场疑似堆放砂石料约 1,200 平方米，涉及农用地。建议优先核对土地权属、地类图斑与现场照片，并填写核查要点表。',
  '已根据对话整理核查要点，并在右侧成果区更新《核查要点表》。转案与否仍需主管在办案页手动确认，转案不等于正式立案。',
]

const DOC_REPLIES = [
  '已读取当前工作区最新核查材料，起草《立案（不予立案）呈批表》草稿。请注意：呈批表草稿仅供核查参考，不代表立案审批已通过。',
]

const LAW_REPLIES = [
  '依据《自然资源违法行为立案查处工作规程（试行）》（自然资发〔2022〕165 号），核查人员应当收集证据材料、查清违法事实，并提出立案或者不予立案建议。',
]

function makeMessages(botId: BotId, count: number, prefix: string): ConversationMessage[] {
  const list: ConversationMessage[] = []
  for (let i = 1; i <= count; i += 1) {
    const isUser = i % 2 === 1
    list.push({
      id: `${prefix}-${i}`,
      role: isUser ? 'user' : 'bot',
      text: isUser
        ? `${prefix} 第 ${i} 条：请继续核对第 ${Math.ceil(i / 2)} 项核查事项的现场情况与依据。`
        : `${prefix} 第 ${i} 条回复：已记录该项核查情况，并与既有核查材料交叉比对，暂无矛盾。`,
      time: `10:${String(i % 60).padStart(2, '0')}`,
    })
  }
  void botId
  return list
}

function seedWorkspace(id: string, recordId: string, scenario: ScenarioId): WorkspaceState {
  const longHistory = scenario === 'long-history'
  const checkEarlier = makeMessages('bot-check', longHistory ? 44 : 8, '核查历史')
  const checkRecent = makeMessages('bot-check', 20, '核查对话')
  if (!longHistory) {
    checkRecent[18] = {
      id: 'check-ready',
      role: 'bot',
      text: '核查要点表已生成，可打开右侧成果区核对后保存新版本。',
      deliverableId: 'del-table-1',
      time: '10:32',
    }
  }
  if (scenario === 'streaming') {
    checkRecent.push({
      id: 'check-streaming',
      role: 'user',
      text: '请继续补充砂石料堆放量测算依据。',
      time: '10:35',
    })
    checkRecent.push({
      id: 'check-streaming-bot',
      role: 'bot',
      text: '正在测算：按现场估算长度 40 米、宽度 30 米、平均堆高 1.5 米……',
      status: 'streaming',
      time: '10:35',
    })
  }
  if (scenario === 'failed') {
    checkRecent.push({
      id: 'check-failed',
      role: 'user',
      text: '失败：请重新核对面积数据。',
      time: '10:36',
    })
    checkRecent.push({
      id: 'check-failed-bot',
      role: 'bot',
      text: '已核对到第 2 项地类图斑时中断。',
      status: 'failed',
      time: '10:36',
    })
  }

  const docRecent: ConversationMessage[] =
    scenario === 'empty'
      ? []
      : [
          {
            id: 'doc-u1',
            role: 'user',
            text: '先帮我搭一份呈批表草稿框架。',
            time: '09:50',
          },
          {
            id: 'doc-b1',
            role: 'bot',
            text: '已按《立案（不予立案）呈批表》格式生成草稿，待核查材料补齐后可继续完善。',
            time: '09:51',
          },
          {
            id: 'doc-b2',
            role: 'bot',
            text: '刚才补充违法事实段落后停止了生成。',
            status: 'stopped',
            time: '09:55',
          },
        ]

  const deliverables: Deliverable[] =
    scenario === 'empty'
      ? []
      : [
          {
            id: 'del-md-1',
            title: '核查材料',
            kind: 'markdown',
            createdAt: '2026-12-12 09:30',
            updatedAt: '2026-12-14 10:20',
            draft: scenario === 'default' ? '# 核查材料\n\n## 一、线索来源\n卫片执法图斑。\n\n## 二、现场情况\n（草稿待补充）' : null,
            draftBaseVersion: scenario === 'default' ? 2 : null,
            botUpdatedNotice:
              scenario === 'default'
                ? '线索核查辅助已更新至 v2，你正在编辑基于 v1 的未保存草稿'
                : undefined,
            versions: [
              {
                version: 1,
                savedAt: '2026-12-12 09:30',
                savedBy: '林晓芸',
                note: '初始核查记录',
                content: '# 核查材料\n\n## 一、线索来源\n卫片执法图斑。\n\n## 二、现场情况\n待现场核查。',
              },
              {
                version: 2,
                savedAt: '2026-12-14 10:20',
                savedBy: '线索核查辅助',
                note: 'Bot 更新：补充面积测算',
                content:
                  '# 核查材料\n\n## 一、线索来源\n卫片执法图斑（2026 年第 4 季度）。\n\n## 二、现场情况\n现场堆放砂石料，占地约 1,200 平方米。\n\n> 注：演示成果仅保存在当前浏览器，不代表服务端归档。',
              },
            ],
          },
          {
            id: 'del-table-1',
            title: '核查要点表',
            kind: 'table',
            createdAt: '2026-12-13 14:00',
            updatedAt: '2026-12-13 14:10',
            draft: null,
            draftBaseVersion: null,
            versions: [
              {
                version: 1,
                savedAt: '2026-12-13 14:10',
                savedBy: '林晓芸',
                note: '补充地类核对',
                content: JSON.stringify([
                  ['土地权属与地类', '涉及集体农用地，待核对最新年度变更调查图斑', '需调取权属证明'],
                  ['违法主体', '某建材有限公司', '营业执照已拍照'],
                  ['占地面积与堆高', '约 1,200 平方米，平均堆高约 1.5 米', '待实测复核'],
                ]),
              },
            ],
          },
          {
            id: 'del-doc-1',
            title: '《立案（不予立案）呈批表》草稿',
            kind: 'markdown',
            createdAt: '2026-12-14 09:50',
            updatedAt: '2026-12-14 09:55',
            draft: null,
            draftBaseVersion: null,
            versions: [
              {
                version: 1,
                savedAt: '2026-12-14 09:55',
                savedBy: '文书起草辅助',
                note: 'Bot 生成：呈批表草稿',
                content:
                  '# 立案（不予立案）呈批表（草稿）\n\n- 线索编号：待补充\n- 核查情况：现场发现堆放砂石料。\n- 承办人建议：待核查完成后填写。',
              },
            ],
          },
        ]

  return {
    id,
    recordId,
    bots: {
      'bot-check': {
        botId: 'bot-check',
        messages: scenario === 'empty' ? [] : checkRecent,
        earlierMessages: checkEarlier,
        loadedEarlier: false,
        status: scenario === 'streaming' ? 'streaming' : scenario === 'failed' ? 'failed' : 'idle',
        draft: scenario === 'default' ? '再补充一下现场照片拍摄时间' : '',
        unread: scenario === 'empty' ? 0 : 2,
      },
      'bot-doc': {
        botId: 'bot-doc',
        messages: docRecent,
        earlierMessages: [],
        loadedEarlier: false,
        status: docRecent.at(-1)?.status === 'stopped' ? 'stopped' : 'idle',
        draft: '',
        unread: 0,
      },
      'bot-law': {
        botId: 'bot-law',
        messages: [],
        earlierMessages: [],
        loadedEarlier: false,
        status: 'idle',
        draft: '',
        unread: 1,
      },
    },
    deliverables,
    selectedDeliverableId: deliverables[0]?.id ?? null,
    panelOpen: false,
  }
}

function baseRecords(actor: DemoActor): WorkbenchRecord[] {
  const all: WorkbenchRecord[] = [
    {
      id: 'clue-014',
      code: 'XS-2026-014',
      kind: 'clue',
      title: '某建材公司涉嫌非法占用农用地堆放砂石料',
      status: 'verifying',
      source: '卫片执法',
      region: '城东街道',
      description: '卫片图斑显示该地块新增大面积硬化与物料堆放，疑似未办理用地手续。',
      assigneeId: 'u-han',
      assigneeName: '林晓芸',
      workspaceId: 'ws-001',
      supervision: '2026-12-13 16:20',
      updatedAt: '2026-12-14 10:32',
    },
    {
      id: 'case-006',
      code: 'AJ-2026-006',
      kind: 'case',
      title: '某专业合作社涉嫌破坏耕地建设养殖棚',
      status: 'in_progress',
      source: '巡查发现',
      region: '南河镇',
      description: '巡查发现耕地内新建钢架棚，已由线索 XS-2026-009 确认转案，沿用原工作区办理。',
      assigneeId: 'u-han',
      assigneeName: '林晓芸',
      workspaceId: 'ws-002',
      sourceClueId: 'clue-009',
      sourceClueCode: 'XS-2026-009',
      updatedAt: '2026-12-14 09:40',
    },
    {
      id: 'clue-015',
      code: 'XS-2026-015',
      kind: 'clue',
      title: '某村组涉嫌未经批准擅自取土',
      status: 'verifying',
      source: '群众举报',
      region: '西郊乡',
      description: '群众反映取土点靠近基本农田边界，需现场核实取土范围与地类。',
      assigneeId: 'u-sup',
      assigneeName: '周正坤',
      workspaceId: 'ws-003',
      updatedAt: '2026-12-13 17:05',
    },
    {
      id: 'clue-016',
      code: 'XS-2026-016',
      kind: 'clue',
      title: '某机械厂涉嫌占用永久基本农田建设厂房',
      status: 'assigned',
      source: '上级交办',
      region: '北工业园',
      description: '交办件要求 5 个工作日内完成现场核查并反馈初步意见。',
      assigneeId: 'u-han',
      assigneeName: '林晓芸',
      workspaceId: null,
      updatedAt: '2026-12-14 08:50',
    },
    {
      id: 'clue-017',
      code: 'XS-2026-017',
      kind: 'clue',
      title: '群众反映某河道管理范围内倾倒建筑垃圾',
      status: 'unassigned',
      source: '群众举报',
      region: '清源街道',
      description: '匿名举报夜间有车辆向河道边倾倒渣土，待主管分派承办人。',
      assigneeId: null,
      assigneeName: null,
      workspaceId: null,
      updatedAt: '2026-12-14 08:10',
    },
    {
      id: 'case-003',
      code: 'AJ-2026-003',
      kind: 'case',
      title: '某采石场涉嫌越界开采矿产资源',
      status: 'closed',
      source: '卫片执法',
      region: '南山镇',
      description: '已结案归档（演示只读工作区）。',
      assigneeId: 'u-han',
      assigneeName: '林晓芸',
      workspaceId: 'ws-004',
      sourceClueId: 'clue-008',
      sourceClueCode: 'XS-2026-008',
      updatedAt: '2026-12-10 15:00',
    },
    {
      id: 'clue-010',
      code: 'XS-2026-010',
      kind: 'clue',
      title: '某地块疑似闲置撂荒（重复举报）',
      status: 'closed',
      source: '群众举报',
      region: '东河村',
      description: '经核对与 XS-2026-004 为同一地块重复举报，未受理即结案。',
      assigneeId: 'u-han',
      assigneeName: '林晓芸',
      workspaceId: null,
      updatedAt: '2026-12-09 11:20',
    },
    {
      id: 'clue-009',
      code: 'XS-2026-009',
      kind: 'clue',
      title: '某专业合作社涉嫌破坏耕地建设养殖棚（来源线索）',
      status: 'converted',
      source: '巡查发现',
      region: '南河镇',
      description: '已确认转案为 AJ-2026-006，本记录仅作只读溯源。',
      assigneeId: 'u-han',
      assigneeName: '林晓芸',
      workspaceId: 'ws-002',
      updatedAt: '2026-12-11 10:00',
    },
  ]
  if (actor.isSupervisor) return all
  // 办案人员仅见本人承办（含本人承办期间结案），未见未分派与他人承办记录。
  return all.filter((r) => r.assigneeId === actor.userId)
}

export function createInitialState(actor: DemoActor, scenario: ScenarioId): PrototypeState {
  const records = baseRecords(actor)
  const effectiveScenario =
    scenario === 'readonly-supervisor' && !actor.isSupervisor ? 'default' : scenario
  const workspaces: Record<string, WorkspaceState> = {
    'ws-001': seedWorkspace('ws-001', 'clue-014', effectiveScenario),
    'ws-002': seedWorkspace('ws-002', 'case-006', 'default'),
    'ws-003': seedWorkspace('ws-003', 'clue-015', 'empty'),
    'ws-004': seedWorkspace('ws-004', 'case-003', 'closed'),
  }
  // 首次进入默认关闭右栏；只保留预置演示数据，不读本地持久化。
  for (const ws of Object.values(workspaces)) ws.panelOpen = false
  if (scenario === 'closed') {
    const rec = records.find((r) => r.id === 'case-003')
    if (rec) {
      rec.status = 'closed'
    }
  }
  if (scenario === 'storage-error') {
    const md = workspaces['ws-001']?.deliverables[0]
    if (md) md.storageFailed = true
  }
  return {
    actor,
    scenario,
    records,
    workspaces,
    selectedBotByWorkspace: { 'ws-001': 'bot-check', 'ws-002': 'bot-doc', 'ws-003': 'bot-check', 'ws-004': 'bot-check' },
    lastViewedRecordId: null,
    listQuery: '',
  }
}

export function replyScriptFor(botId: BotId, turn: number): string {
  const pool = botId === 'bot-check' ? CHECK_REPLIES : botId === 'bot-doc' ? DOC_REPLIES : LAW_REPLIES
  return pool[turn % pool.length] ?? pool[0]!
}

export function botById(botId: BotId): BotDefinition {
  return BOTS.find((b) => b.id === botId) ?? BOTS[0]!
}

export function statusMetaOf(record: WorkbenchRecord, traceConverted = false): { label: string; tone: StatusTone } {
  if (traceConverted) return RECORD_STATUS_META.converted
  return RECORD_STATUS_META[record.status]
}

export function isWorkspaceWritable(
  actor: DemoActor,
  record: WorkbenchRecord | undefined,
  traceConverted: boolean,
): boolean {
  if (!record || traceConverted) return false
  if (record.status !== 'verifying' && record.status !== 'in_progress') return false
  return record.assigneeId === actor.userId
}
