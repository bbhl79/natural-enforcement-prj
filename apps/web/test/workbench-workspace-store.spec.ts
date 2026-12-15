// 工作区种子骨架、工作区聚合存储与 bootstrap（#203 / SPEC §5、§8）：
// 固定 ID/时间戳、C/D/E/F2 工作区、C 核查材料 v1、E 沿用同一 workspaceId、F2 只读工作区、
// 已初始化 meta 不覆盖用户操作。
import { describe, expect, it } from 'vitest'
import {
  CaseWorkspaceSchema,
  ConversationSchema,
  DeliverableSchema,
  DeliverableVersionSchema,
} from '@ne/contracts'
import {
  WORKBENCH_DELIVERABLE_IDS,
  WORKBENCH_CONVERSATION_IDS,
  WORKBENCH_SEED_BOTS,
  WORKBENCH_SEED_RECORDS,
  WORKBENCH_SEED_TIMESTAMPS,
  WORKBENCH_SEED_WORKSPACES,
  WORKBENCH_VERSION_IDS,
  WORKBENCH_WORKSPACE_IDS,
  buildWorkbenchSeedWorkspaces,
} from '../src/workbench/seeds.js'
import {
  readWorkspaceData,
  writeWorkspaceData,
  type WorkspaceData,
} from '../src/workbench/workspace-store.js'
import { bootstrapWorkbenchDemoStorage } from '../src/workbench/bootstrap.js'
import { readRawValue, workspaceStorageKey, writeRawValue } from '../src/workbench/storage.js'

class MemoryStorage implements Storage {
  private map = new Map<string, string>()
  get length(): number {
    return this.map.size
  }
  clear(): void {
    this.map.clear()
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) ?? null) : null
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null
  }
  removeItem(key: string): void {
    this.map.delete(key)
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value))
  }
}

const NOW = WORKBENCH_SEED_TIMESTAMPS.metaInitializedAt

describe('工作区种子骨架（C/D/E/F2）', () => {
  it('固定 ID 全部唯一且为 UUID；工作区键覆盖 C、D、E、F2', () => {
    const conversationIds = Object.values(WORKBENCH_CONVERSATION_IDS).flatMap((item) =>
      Object.values(item),
    )
    const deliverableIds = Object.values(WORKBENCH_DELIVERABLE_IDS).flatMap((item) =>
      Object.values(item),
    )
    const versionIds = Object.values(WORKBENCH_VERSION_IDS).flatMap((item) => Object.values(item))
    const all = [...conversationIds, ...deliverableIds, ...versionIds]
    expect(conversationIds).toHaveLength(12)
    expect(new Set(all).size).toBe(all.length)
    for (const id of all) {
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    }
    expect(Object.keys(WORKBENCH_SEED_WORKSPACES).sort()).toEqual(
      [
        WORKBENCH_WORKSPACE_IDS.c,
        WORKBENCH_WORKSPACE_IDS.d,
        WORKBENCH_WORKSPACE_IDS.e,
        WORKBENCH_WORKSPACE_IDS.f2,
      ].sort(),
    )
  })

  it('每个种子工作区均有固定目录顺序的 3 个 Bot 对话，且通过契约校验', () => {
    const botOrder = WORKBENCH_SEED_BOTS.map((bot) => bot.id)
    for (const [workspaceId, data] of Object.entries(WORKBENCH_SEED_WORKSPACES)) {
      expect(CaseWorkspaceSchema.parse(data.workspace)).toEqual(data.workspace)
      expect(data.workspace.id).toBe(workspaceId)
      expect(data.conversations).toHaveLength(3)
      expect(data.conversations.map((item) => item.botId)).toEqual(botOrder)
      for (const conversation of data.conversations) {
        expect(ConversationSchema.parse(conversation)).toEqual(conversation)
        expect(conversation.workspaceId).toBe(workspaceId)
      }
      if (workspaceId === WORKBENCH_WORKSPACE_IDS.d) {
        // #204：情境 D 预置长历史对话与 stopped/failed 辅助对话消息
        expect(data.messages.length).toBeGreaterThanOrEqual(60)
      } else {
        expect(data.messages).toEqual([])
      }
      for (const deliverable of data.deliverables) {
        expect(DeliverableSchema.parse(deliverable)).toEqual(deliverable)
        expect(deliverable.workspaceId).toBe(workspaceId)
      }
      for (const version of data.versions) {
        expect(DeliverableVersionSchema.parse(version)).toEqual(version)
        expect(version.workspaceId).toBe(workspaceId)
      }
    }
  })

  it('情境 C：3 个空对话 + 1 份预置「核查材料」v1（origin=seed）', () => {
    const data = WORKBENCH_SEED_WORKSPACES[WORKBENCH_WORKSPACE_IDS.c]!
    expect(data.workspace.originClueId).toBe('b0000000-0000-4000-8000-000000000003')
    expect(data.workspace.caseId).toBeNull()
    expect(data.workspace.createdAt).toBe(WORKBENCH_SEED_TIMESTAMPS.cWorkspaceCreatedAt)
    expect(data.conversations.map((item) => item.id)).toEqual([
      WORKBENCH_CONVERSATION_IDS.c.verification,
      WORKBENCH_CONVERSATION_IDS.c.drafting,
      WORKBENCH_CONVERSATION_IDS.c.regulation,
    ])
    expect(data.deliverables).toHaveLength(1)
    const material = data.deliverables[0]!
    expect(material).toMatchObject({
      id: WORKBENCH_DELIVERABLE_IDS.c.material,
      title: '核查材料',
      kind: 'markdown',
      origin: 'seed',
      latestVersionId: WORKBENCH_VERSION_IDS.c.materialV1,
      latestVersionNumber: 1,
      revision: 1,
    })
    expect(data.versions).toHaveLength(1)
    const v1 = data.versions[0]!
    expect(v1).toMatchObject({
      id: WORKBENCH_VERSION_IDS.c.materialV1,
      deliverableId: material.id,
      versionNumber: 1,
      content: { kind: 'markdown' },
    })
    expect(v1.content.kind === 'markdown' && v1.content.markdown.trim().length > 0).toBe(true)
    expect(v1.savedBy.kind).toBe('user')
  })

  it('情境 E：已转案案件沿用同一 workspaceId；情境 F2：核查中结案有只读工作区；不预置已结案案件', () => {
    const e = WORKBENCH_SEED_WORKSPACES[WORKBENCH_WORKSPACE_IDS.e]!
    const caseE = WORKBENCH_SEED_RECORDS.cases.find(
      (item) => item.id === 'c0000000-0000-4000-8000-000000000001',
    )!
    expect(e.workspace.originClueId).toBe(caseE.sourceClueId)
    expect(e.workspace.caseId).toBe(caseE.id)
    expect(caseE.workspaceId).toBe(WORKBENCH_WORKSPACE_IDS.e)
    expect(WORKBENCH_SEED_RECORDS.cases.some((item) => item.status === 'closed')).toBe(false)

    const f2 = WORKBENCH_SEED_WORKSPACES[WORKBENCH_WORKSPACE_IDS.f2]!
    expect(f2.workspace.originClueId).toBe('b0000000-0000-4000-8000-000000000007')
    expect(f2.workspace.caseId).toBeNull()
    expect(f2.deliverables.length).toBeGreaterThanOrEqual(1)
  })

  it('种子构建器每次返回独立深拷贝', () => {
    const first = buildWorkbenchSeedWorkspaces()
    expect(first).toEqual(WORKBENCH_SEED_WORKSPACES)
    first[WORKBENCH_WORKSPACE_IDS.c]!.deliverables[0]!.title = '被修改'
    first[WORKBENCH_WORKSPACE_IDS.c]!.conversations.pop()
    const second = buildWorkbenchSeedWorkspaces()
    expect(second[WORKBENCH_WORKSPACE_IDS.c]!.deliverables[0]!.title).toBe('核查材料')
    expect(second[WORKBENCH_WORKSPACE_IDS.c]!.conversations).toHaveLength(3)
  })
})

describe('工作区聚合存储与 bootstrap', () => {
  it('bootstrap 写入 C/D/E/F2 工作区键；meta 存在时再次 bootstrap 不覆盖用户修改', () => {
    const storage = new MemoryStorage()
    const result = bootstrapWorkbenchDemoStorage({ storage, now: NOW })
    expect(result.status).toBe('seeded')
    for (const workspaceId of Object.values(WORKBENCH_WORKSPACE_IDS)) {
      expect(readRawValue(workspaceStorageKey(workspaceId), storage)).not.toBeNull()
      const read = readWorkspaceData(workspaceId, { storage })
      expect(read.status).toBe('ok')
      expect(read.resetNeeded).toBe(false)
      expect(read.data).toEqual(WORKBENCH_SEED_WORKSPACES[workspaceId])
    }

    const cId = WORKBENCH_WORKSPACE_IDS.c
    const before = readWorkspaceData(cId, { storage }).data as WorkspaceData
    const modified: WorkspaceData = {
      ...before,
      workspace: { ...before.workspace, updatedAt: '2026-12-05T00:00:00.000Z' },
      deliverables: before.deliverables.filter((item) => item.id !== WORKBENCH_DELIVERABLE_IDS.c.material),
      versions: [],
    }
    writeWorkspaceData(cId, modified, { storage, now: '2026-12-05T00:00:00.000Z' })
    const rawBefore = readRawValue(workspaceStorageKey(cId), storage)

    const again = bootstrapWorkbenchDemoStorage({ storage, now: '2026-12-06T00:00:00.000Z' })
    expect(again.status).toBe('initialized')
    expect(readRawValue(workspaceStorageKey(cId), storage)).toBe(rawBefore)
    expect(readWorkspaceData(cId, { storage }).data?.deliverables).toEqual([])
  })

  it('未知 workspaceId 返回 missing 且 meta 存在时 resetNeeded；损坏键隔离备份不抛异常', () => {
    const storage = new MemoryStorage()
    bootstrapWorkbenchDemoStorage({ storage, now: NOW })
    const missing = readWorkspaceData('00000000-0000-4000-8000-0000000000ff', { storage })
    expect(missing.status).toBe('missing')
    expect(missing.resetNeeded).toBe(true)
    expect(missing.data).toBeNull()

    const cId = WORKBENCH_WORKSPACE_IDS.c
    writeRawValue(workspaceStorageKey(cId), '{broken', storage)
    const broken = readWorkspaceData(cId, { storage, now: NOW })
    expect(broken.status).toBe('reset_needed')
    expect(broken.resetNeeded).toBe(true)
    expect(broken.backupKey).toMatch(/^ne:workbench-demo-backup:/)
  })
})

describe('情境 D 多成果与多版本种子（#209 / SPEC §5，供 #213 统一断言）', () => {
  it('包含核查材料、核查要点表、立案呈批表草稿；含多版本、Bot 保存人与「恢复自 vN」记录', async () => {
    const { WORKBENCH_BOT_DELIVERABLE_NOTES, WORKBENCH_BOT_DELIVERABLE_TARGETS } = await import(
      '@ne/contracts'
    )
    const d = WORKBENCH_SEED_WORKSPACES[WORKBENCH_WORKSPACE_IDS.d]!
    const titles = d.deliverables.map((item) => item.title)
    expect(titles).toEqual([
      '核查材料',
      WORKBENCH_BOT_DELIVERABLE_TARGETS.verificationPoints.title,
      WORKBENCH_BOT_DELIVERABLE_TARGETS.filingForm.title,
    ])

    const material = d.deliverables.find((item) => item.title === '核查材料')!
    expect(material).toMatchObject({
      id: WORKBENCH_DELIVERABLE_IDS.d.material,
      kind: 'markdown',
      origin: 'seed',
      latestVersionId: WORKBENCH_VERSION_IDS.d.materialV3,
      latestVersionNumber: 3,
    })
    const materialVersions = d.versions
      .filter((item) => item.deliverableId === material.id)
      .sort((a, b) => a.versionNumber - b.versionNumber)
    expect(materialVersions.map((item) => item.versionNumber)).toEqual([1, 2, 3])
    expect(materialVersions[2]).toMatchObject({
      id: WORKBENCH_VERSION_IDS.d.materialV3,
      note: '恢复自 v1',
    })
    expect(materialVersions[2]!.content).toEqual(materialVersions[0]!.content)

    const points = d.deliverables.find(
      (item) => item.id === WORKBENCH_DELIVERABLE_IDS.d.points,
    )!
    expect(points).toMatchObject({
      title: WORKBENCH_BOT_DELIVERABLE_TARGETS.verificationPoints.title,
      kind: 'table',
      origin: 'bot',
      latestVersionId: WORKBENCH_VERSION_IDS.d.pointsV2,
      latestVersionNumber: 2,
    })
    const pointVersions = d.versions.filter(
      (item) => item.deliverableId === points.id,
    )
    expect(pointVersions).toHaveLength(2)
    expect(pointVersions.find((item) => item.versionNumber === 1)?.note).toBe(
      WORKBENCH_BOT_DELIVERABLE_NOTES.generate,
    )
    expect(pointVersions.find((item) => item.versionNumber === 2)?.note).toBe(
      WORKBENCH_BOT_DELIVERABLE_NOTES.update,
    )
    for (const version of pointVersions) {
      expect(version.savedBy).toMatchObject({
        id: 'clue-verification',
        displayName: WORKBENCH_SEED_BOTS[0]!.name,
        kind: 'bot',
      })
    }

    const filing = d.deliverables.find(
      (item) => item.id === WORKBENCH_DELIVERABLE_IDS.d.filingForm,
    )!
    expect(filing).toMatchObject({
      title: WORKBENCH_BOT_DELIVERABLE_TARGETS.filingForm.title,
      kind: 'markdown',
      origin: 'bot',
      latestVersionId: WORKBENCH_VERSION_IDS.d.filingFormV2,
      latestVersionNumber: 2,
    })
    const filingVersions = d.versions.filter((item) => item.deliverableId === filing.id)
    expect(filingVersions).toHaveLength(2)
    expect(filingVersions.find((item) => item.versionNumber === 1)?.note).toBe(
      WORKBENCH_BOT_DELIVERABLE_NOTES.generate,
    )
    expect(filingVersions.find((item) => item.versionNumber === 2)?.note).toBe(
      WORKBENCH_BOT_DELIVERABLE_NOTES.update,
    )
    for (const version of filingVersions) {
      expect(version.savedBy).toMatchObject({
        id: 'document-drafting',
        displayName: WORKBENCH_SEED_BOTS[1]!.name,
        kind: 'bot',
      })
    }
  })
})
