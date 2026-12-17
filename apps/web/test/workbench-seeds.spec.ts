// 演示种子基线（#199 / 规格 §5）：情境 A–F 线索/案件/督办记录层、3 个 Bot 目录、
// 固定 UUID/编号/时间戳常量与纯确定性构建器。
import { describe, expect, it } from 'vitest'
import {
  BotDefinitionSchema,
  CaseRecordSchema,
  ClueRecordSchema,
  DemoActorSchema,
  SupervisionRecordSchema,
  WORKBENCH_CONVERSATION_SCRIPTS,
  WORKBENCH_ROUTES,
  type DemoActor,
} from '@ne/contracts'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_CASE_IDS,
  WORKBENCH_CLUE_IDS,
  WORKBENCH_RECORD_NUMBERS,
  WORKBENCH_SEED_ACTORS,
  WORKBENCH_SEED_ACTOR_LIST,
  WORKBENCH_SEED_BOTS,
  WORKBENCH_SEED_DEFAULT_ACTOR_ID,
  WORKBENCH_SEED_RECORDS,
  WORKBENCH_SEED_TIMESTAMPS,
  WORKBENCH_SEED_VERSION,
  WORKBENCH_SEED_WORKSPACES,
  WORKBENCH_SUPERVISION_IDS,
  WORKBENCH_WORKSPACE_IDS,
  buildWorkbenchSeedRecords,
} from '../src/workbench/seeds.js'

describe('固定标识与编号常量', () => {
  it('种子版本与固定 UUID / 编号为合法值且互不重复', () => {
    expect(WORKBENCH_SEED_VERSION).toBe(1)
    expect(Object.values(WORKBENCH_ACTOR_IDS)).toHaveLength(3)
    expect(Object.values(WORKBENCH_CLUE_IDS)).toHaveLength(7)
    expect(Object.values(WORKBENCH_CASE_IDS)).toEqual([WORKBENCH_CASE_IDS.e])
    const allIds = [
      ...Object.values(WORKBENCH_ACTOR_IDS),
      ...Object.values(WORKBENCH_CLUE_IDS),
      ...Object.values(WORKBENCH_CASE_IDS),
      ...Object.values(WORKBENCH_WORKSPACE_IDS),
      ...Object.values(WORKBENCH_SUPERVISION_IDS),
    ]
    expect(new Set(allIds).size).toBe(allIds.length)
    for (const id of allIds) {
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    }
    expect(WORKBENCH_RECORD_NUMBERS.clues).toEqual({
      a: 'XS-2026-0001',
      b: 'XS-2026-0002',
      c: 'XS-2026-0003',
      d: 'XS-2026-0004',
      e: 'XS-2026-0005',
      f1: 'XS-2026-0006',
      f2: 'XS-2026-0007',
    })
    expect(WORKBENCH_RECORD_NUMBERS.cases).toEqual({ e: 'AJ-2026-0001' })
    for (const timestamp of Object.values(WORKBENCH_SEED_TIMESTAMPS)) {
      expect(Number.isNaN(Date.parse(timestamp))).toBe(false)
      expect(timestamp.endsWith('Z')).toBe(true)
    }
  })

  it('3 个演示身份：1 主管 + 2 办案人员，导入具名与角色固定', () => {
    expect(WORKBENCH_SEED_ACTOR_LIST).toHaveLength(3)
    const roles = WORKBENCH_SEED_ACTOR_LIST.map((actor) => actor.demoRole)
    expect(roles.filter((role) => role === 'supervisor')).toHaveLength(1)
    expect(roles.filter((role) => role === 'handler')).toHaveLength(2)
    expect(WORKBENCH_SEED_ACTORS.supervisor.id).toBe(WORKBENCH_ACTOR_IDS.supervisor)
    expect(WORKBENCH_SEED_ACTORS.handler1.id).toBe(WORKBENCH_ACTOR_IDS.handler1)
    expect(WORKBENCH_SEED_ACTORS.handler2.id).toBe(WORKBENCH_ACTOR_IDS.handler2)
    expect(WORKBENCH_SEED_DEFAULT_ACTOR_ID).toBe(WORKBENCH_ACTOR_IDS.supervisor)
    for (const actor of WORKBENCH_SEED_ACTOR_LIST) {
      expect(DemoActorSchema.parse(actor)).toEqual(actor)
      expect(actor.displayName.length).toBeGreaterThan(0)
    }
    const names = new Set(WORKBENCH_SEED_ACTOR_LIST.map((actor) => actor.displayName))
    expect(names.size).toBe(3)
  })
})

describe('3 个固定 Bot 目录', () => {
  it('顺序按 sortOrder、ID 固定为 3 个、每个恰有 3 条建议提问', () => {
    expect([...WORKBENCH_SEED_BOTS].map((bot) => bot.id)).toEqual([
      'clue-verification',
      'document-drafting',
      'regulation-search',
    ])
    expect([...WORKBENCH_SEED_BOTS].map((bot) => bot.sortOrder)).toEqual([1, 2, 3])
    for (const bot of WORKBENCH_SEED_BOTS) {
      expect(BotDefinitionSchema.parse(bot)).toEqual(bot)
      expect(bot.suggestedPrompts).toHaveLength(3)
      expect(new Set(bot.suggestedPrompts).size).toBe(3)
      expect(bot.name.length).toBeGreaterThan(0)
      expect(bot.intro.length).toBeGreaterThan(0)
    }
    expect(WORKBENCH_SEED_BOTS.map((bot) => bot.name)).toEqual([
      '线索核查辅助',
      '文书起草辅助',
      '法规检索辅助',
    ])
  })

  it('文书与术语采用规程口径：不出现「核查报告」，起草话术与脚本使用「核查材料」', () => {
    const drafting = WORKBENCH_SEED_BOTS.find((bot) => bot.id === 'document-drafting')!
    expect(drafting.intro).toContain('核查材料')
    expect(drafting.suggestedPrompts).toContain('帮我起草一份核查材料')
    expect(
      WORKBENCH_CONVERSATION_SCRIPTS['document-drafting'].some((script) =>
        script.keywords.includes('核查材料'),
      ),
    ).toBe(true)
    expect(
      JSON.stringify([
        WORKBENCH_SEED_BOTS,
        WORKBENCH_SEED_WORKSPACES,
        WORKBENCH_CONVERSATION_SCRIPTS,
      ]),
    ).not.toContain('核查报告')
  })
})

describe('情境 A–F 记录层', () => {
  it('全部种子通过契约校验，包含 3 个身份、7 条线索、1 件案件、3 条督办', () => {
    const data = WORKBENCH_SEED_RECORDS
    expect(data.actors).toHaveLength(3)
    expect(data.clues).toHaveLength(7)
    expect(data.cases).toHaveLength(1)
    expect(data.supervisions).toHaveLength(3)
    for (const actor of data.actors) expect(DemoActorSchema.parse(actor)).toEqual(actor)
    for (const clue of data.clues) expect(ClueRecordSchema.parse(clue)).toEqual(clue)
    for (const item of data.cases) expect(CaseRecordSchema.parse(item)).toEqual(item)
    for (const supervision of data.supervisions) {
      expect(SupervisionRecordSchema.parse(supervision)).toEqual(supervision)
    }
  })

  it('情境 A：未分派线索（仅主管可见，无承办人/工作区/案件）', () => {
    const clue = clueById(WORKBENCH_CLUE_IDS.a)
    expect(clue.clueNo).toBe('XS-2026-0001')
    expect(clue.status).toBe('unassigned')
    expect(clue.assigneeId).toBeNull()
    expect(clue.workspaceId).toBeNull()
    expect(clue.caseId).toBeNull()
    expect(clue.illegalType).toBe('违法占用耕地')
    expect(clue.receivedAt).toBe(WORKBENCH_SEED_TIMESTAMPS.aReceivedAt)
    expect(clue.updatedAt).toBe(WORKBENCH_SEED_TIMESTAMPS.aUpdatedAt)
  })

  it('情境 B：已分派给办案人员周敏的待受理线索（无工作区、无违法类型可回退来源中文）', () => {
    const clue = clueById(WORKBENCH_CLUE_IDS.b)
    expect(clue.clueNo).toBe('XS-2026-0002')
    expect(clue.status).toBe('assigned')
    expect(clue.assigneeId).toBe(WORKBENCH_ACTOR_IDS.handler1)
    expect(clue.workspaceId).toBeNull()
    expect(clue.caseId).toBeNull()
    expect(clue.illegalType).toBeNull()
    expect(clue.source).toBe('public_report')
    expect(clue.sourceDetail).not.toBeNull()
    expect(clue.updatedAt).toBe(WORKBENCH_SEED_TIMESTAMPS.bUpdatedAt)
  })

  it('情境 C：核查中线索绑定工作区，绑办案人员吴磊', () => {
    const clue = clueById(WORKBENCH_CLUE_IDS.c)
    expect(clue.clueNo).toBe('XS-2026-0003')
    expect(clue.status).toBe('verifying')
    expect(clue.assigneeId).toBe(WORKBENCH_ACTOR_IDS.handler2)
    expect(clue.workspaceId).toBe(WORKBENCH_WORKSPACE_IDS.c)
    expect(clue.caseId).toBeNull()
  })

  it('情境 D：核查中长历史线索，至少 1 条历史督办（actual 2 条，最新时间与 updatedAt 对齐）', () => {
    const clue = clueById(WORKBENCH_CLUE_IDS.d)
    expect(clue.clueNo).toBe('XS-2026-0004')
    expect(clue.status).toBe('verifying')
    expect(clue.assigneeId).toBe(WORKBENCH_ACTOR_IDS.handler1)
    expect(clue.workspaceId).toBe(WORKBENCH_WORKSPACE_IDS.d)
    const supervisions = WORKBENCH_SEED_RECORDS.supervisions.filter(
      (item) => item.targetType === 'clue' && item.targetId === WORKBENCH_CLUE_IDS.d,
    )
    expect(supervisions.length).toBeGreaterThanOrEqual(1)
    expect(supervisions.map((item) => item.id)).toEqual([
      WORKBENCH_SUPERVISION_IDS.d1,
      WORKBENCH_SUPERVISION_IDS.d2,
    ])
    const latest = [...supervisions].sort(
      (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
    )[0]
    expect(latest?.createdAt).toBe(WORKBENCH_SEED_TIMESTAMPS.dSupervision2At)
    expect(clue.updatedAt).toBe(latest?.createdAt)
    for (const supervision of supervisions) {
      expect(supervision.supervisorId).toBe(WORKBENCH_ACTOR_IDS.supervisor)
    }
  })

  it('情境 E：已转案线索 + 办理中案件共享同一工作区与来源线索，承办人吴磊', () => {
    const clue = clueById(WORKBENCH_CLUE_IDS.e)
    const item = WORKBENCH_SEED_RECORDS.cases.find((candidate) => candidate.id === WORKBENCH_CASE_IDS.e)
    expect(item).toBeDefined()
    if (!item) throw new Error('missing seeded case')
    expect(clue.status).toBe('converted')
    expect(clue.clueNo).toBe('XS-2026-0005')
    expect(clue.assigneeId).toBe(WORKBENCH_ACTOR_IDS.handler2)
    expect(clue.workspaceId).toBe(WORKBENCH_WORKSPACE_IDS.e)
    expect(clue.caseId).toBe(WORKBENCH_CASE_IDS.e)
    expect(item.caseNo).toBe('AJ-2026-0001')
    expect(item.status).toBe('in_progress')
    expect(item.assigneeId).toBe(WORKBENCH_ACTOR_IDS.handler2)
    expect(item.workspaceId).toBe(clue.workspaceId)
    expect(item.sourceClueId).toBe(clue.id)
    expect(item.sourceClueNo).toBe(clue.clueNo)
    expect(item.convertedBy).toBe(WORKBENCH_ACTOR_IDS.supervisor)
    expect(item.convertedAt).toBe(WORKBENCH_SEED_TIMESTAMPS.eConvertedAt)
    expect(item.createdAt).toBe(WORKBENCH_SEED_TIMESTAMPS.eConvertedAt)
    const caseSupervisions = WORKBENCH_SEED_RECORDS.supervisions.filter(
      (sup) => sup.targetType === 'case' && sup.targetId === item.id,
    )
    expect(caseSupervisions.map((sup) => sup.id)).toEqual([WORKBENCH_SUPERVISION_IDS.e1])
    expect(caseSupervisions[0]?.createdAt).toBe(item.updatedAt)
  })

  it('情境 F：两条已结案线索，一条未建工作区（重复并入），一条有工作区（其他理由 + 转其他渠道）', () => {
    const f1 = clueById(WORKBENCH_CLUE_IDS.f1)
    const f2 = clueById(WORKBENCH_CLUE_IDS.f2)
    expect(f1.status).toBe('closed')
    expect(f1.workspaceId).toBeNull()
    expect(f1.assigneeId).toBe(WORKBENCH_ACTOR_IDS.handler2)
    expect(f1.closeReason).toEqual({ kind: 'duplicate', note: null })
    expect(f1.closeDisposition?.kind).toBe('merged')
    expect(f1.closedAt).toBe(WORKBENCH_SEED_TIMESTAMPS.f1ClosedAt)
    expect(f1.closedBy).toBe(WORKBENCH_ACTOR_IDS.supervisor)

    expect(f2.status).toBe('closed')
    expect(f2.workspaceId).toBe(WORKBENCH_WORKSPACE_IDS.f2)
    expect(f2.assigneeId).toBe(WORKBENCH_ACTOR_IDS.handler1)
    expect(f2.closeReason?.kind).toBe('other')
    expect(f2.closeReason?.note?.trim().length).toBeGreaterThan(0)
    expect(f2.closeDisposition?.kind).toBe('transferred')
    expect(f2.closeDisposition?.detail?.trim().length).toBeGreaterThan(0)
    expect(f2.closedAt).toBe(WORKBENCH_SEED_TIMESTAMPS.f2ClosedAt)
    expect(f2.closedBy).toBe(WORKBENCH_ACTOR_IDS.supervisor)
  })

  it('承办人分布覆盖按角色过滤：周敏 B/D/F2，吴磊 C/E/F1，A 未分派', () => {
    const byHandler1 = WORKBENCH_SEED_RECORDS.clues
      .filter((clue) => clue.assigneeId === WORKBENCH_ACTOR_IDS.handler1)
      .map((clue) => clue.clueNo)
    const byHandler2Clues = WORKBENCH_SEED_RECORDS.clues
      .filter((clue) => clue.assigneeId === WORKBENCH_ACTOR_IDS.handler2)
      .map((clue) => clue.clueNo)
    const byHandler2Cases = WORKBENCH_SEED_RECORDS.cases
      .filter((item) => item.assigneeId === WORKBENCH_ACTOR_IDS.handler2)
      .map((item) => item.caseNo)
    expect(byHandler1).toEqual(['XS-2026-0002', 'XS-2026-0004', 'XS-2026-0007'])
    expect(byHandler2Clues).toEqual(['XS-2026-0003', 'XS-2026-0005', 'XS-2026-0006'])
    expect(byHandler2Cases).toEqual(['AJ-2026-0001'])
    const unassigned = WORKBENCH_SEED_RECORDS.clues.filter((clue) => clue.assigneeId === null)
    expect(unassigned.map((clue) => clue.clueNo)).toEqual(['XS-2026-0001'])
  })

  it('排序基线：C 与 D 的 updatedAt 同刻但接收时间不同（D 更早），F2 最新', () => {
    const c = clueById(WORKBENCH_CLUE_IDS.c)
    const d = clueById(WORKBENCH_CLUE_IDS.d)
    const f2 = clueById(WORKBENCH_CLUE_IDS.f2)
    expect(c.updatedAt).toBe(d.updatedAt)
    expect(Date.parse(c.receivedAt)).toBeGreaterThan(Date.parse(d.receivedAt))
    expect(Date.parse(f2.updatedAt)).toBeGreaterThan(Date.parse(c.updatedAt))
  })

  it('工作区 ID 与页面路由辅助兼容（列表行目标由 workspaceId 决定）', () => {
    const d = clueById(WORKBENCH_CLUE_IDS.d)
    expect(WORKBENCH_ROUTES.workspace.replace(':workspaceId', d.workspaceId ?? '')).toBe(
      `/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.d}`,
    )
    const actorsById = new Map<string, DemoActor>(
      WORKBENCH_SEED_RECORDS.actors.map((actor) => [actor.id, actor]),
    )
    expect(actorsById.get(WORKBENCH_ACTOR_IDS.handler1)?.displayName).toBe('周敏')
    expect(actorsById.get(WORKBENCH_ACTOR_IDS.handler2)?.displayName).toBe('吴磊')
  })
})

describe('种子构建器确定性', () => {
  it('每次返回独立深拷贝且内容与常量一致；修改副本不影响下一次或常量', () => {
    const first = buildWorkbenchSeedRecords()
    expect(first).toEqual(WORKBENCH_SEED_RECORDS)
    first.clues[0]!.title = '被修改的标题'
    first.actors.pop()
    first.supervisions[0]!.requirement = '被修改的要求'
    const second = buildWorkbenchSeedRecords()
    expect(second).toEqual(WORKBENCH_SEED_RECORDS)
    expect(second.clues[0]?.title).toBe('越秀区流花街道违法占用耕地建设厂房线索')
    expect(second.actors).toHaveLength(3)
    expect(second.supervisions[0]?.requirement).not.toBe('被修改的要求')
    expect(first).not.toBe(second)
    expect(WORKBENCH_SEED_RECORDS.clues[0]?.title).toBe('越秀区流花街道违法占用耕地建设厂房线索')
  })
})

function clueById(id: string) {
  const clue = WORKBENCH_SEED_RECORDS.clues.find((item) => item.id === id)
  if (!clue) throw new Error(`missing seeded clue ${id}`)
  return clue
}
