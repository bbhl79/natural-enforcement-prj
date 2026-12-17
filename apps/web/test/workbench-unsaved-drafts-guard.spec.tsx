// 可复用未保存草稿离开确认入口（#209 / 供 #211 确认转案、#212 线索结案接入）：
// useUnsavedDeliverableDraftsGuard 只处理未保存草稿，已保存成果/版本/工作区 ID 沿用不复制不丢弃。
import { afterEach, describe, expect, it } from 'vitest'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import {
  deleteDeliverableDraft,
  readDeliverableDraft,
  writeDeliverableDraft,
} from '../src/workbench/deliverable-drafts.js'
import { bootstrapWorkbenchDemoStorage } from '../src/workbench/bootstrap.js'
import {
  useUnsavedDeliverableDraftsGuard,
  type UnsavedDraftsLeaveChoice,
} from '../src/workbench/workspace/use-unsaved-deliverable-drafts-guard.js'
import { UnsavedDraftsLeaveModal } from '../src/workbench/workspace/UnsavedDraftsLeaveModal.js'
import { readWorkspaceData } from '../src/workbench/workspace-store.js'
import {
  WORKBENCH_DELIVERABLE_IDS,
  WORKBENCH_VERSION_IDS,
  WORKBENCH_WORKSPACE_IDS,
} from '../src/workbench/seeds.js'

const USER = 'a0000000-0000-4000-8000-000000000002'
const C = {
  workspaceId: WORKBENCH_WORKSPACE_IDS.c,
  deliverableId: WORKBENCH_DELIVERABLE_IDS.c.material,
  versionId: WORKBENCH_VERSION_IDS.c.materialV1,
}
const E = {
  workspaceId: WORKBENCH_WORKSPACE_IDS.e,
  deliverableId: WORKBENCH_DELIVERABLE_IDS.e.material,
  versionId: WORKBENCH_VERSION_IDS.e.materialV1,
}

afterEach(() => {
  cleanup()
  window.localStorage.clear()
})

function GuardHarness({
  onChoice,
  enabled = true,
}: {
  onChoice: (choice: UnsavedDraftsLeaveChoice) => void
  enabled?: boolean
}) {
  const guard = useUnsavedDeliverableDraftsGuard({
    userId: USER,
    workspaceId: C.workspaceId,
    enabled,
  })
  return (
    <div>
      <button
        type="button"
        data-testid="leave-trigger"
        onClick={(event) => guard.requestLeave(onChoice, { returnFocusTo: event.currentTarget })}
      >
        执行离开动作
      </button>
      <UnsavedDraftsLeaveModal {...guard.modal} />
    </div>
  )
}

function subSnapshot(workspaceId: string) {
  const read = readWorkspaceData(workspaceId, { storage: window.localStorage })
  expect(read.status).toBe('ok')
  return {
    workspaceId: read.data!.workspace.id,
    caseId: read.data!.workspace.caseId,
    deliverables: read.data!.deliverables,
    versions: read.data!.versions,
  }
}

describe('useUnsavedDeliverableDraftsGuard 可复用离开入口（WB-DELIV-06、WB-ACTION-12）', () => {
  it('无草稿时直接执行；有草稿时 Esc/取消不执行；保留保留草稿；放弃只清当前工作区草稿且已保存成果沿用', async () => {
    bootstrapWorkbenchDemoStorage({ storage: window.localStorage })
    const cBefore = subSnapshot(C.workspaceId)
    const eBefore = subSnapshot(E.workspaceId)
    const choices: UnsavedDraftsLeaveChoice[] = []
    render(<GuardHarness onChoice={(choice) => choices.push(choice)} />)

    // 无草稿：直接执行，不弹窗
    const trigger = screen.getByTestId('leave-trigger')
    trigger.focus()
    fireEvent.click(trigger)
    expect(choices).toEqual(['keep'])
    expect(screen.queryByRole('dialog')).toBeNull()

    // 写入当前工作区草稿与其他工作区草稿
    writeDeliverableDraft(USER, {
      workspaceId: C.workspaceId,
      deliverableId: C.deliverableId,
      baseVersionId: C.versionId,
      baseVersionNumber: 1,
      content: { kind: 'markdown', markdown: 'C 草稿' },
      updatedAt: '2026-03-12T00:00:00.000Z',
    })
    writeDeliverableDraft(USER, {
      workspaceId: E.workspaceId,
      deliverableId: E.deliverableId,
      baseVersionId: E.versionId,
      baseVersionNumber: 1,
      content: { kind: 'markdown', markdown: 'E 草稿' },
      updatedAt: '2026-03-12T00:00:00.000Z',
    })

    // Esc 等同取消：不回调、保留草稿、焦点回触发
    trigger.focus()
    fireEvent.click(trigger)
    let dialog = await screen.findByRole('dialog', { name: '离开确认' })
    expect(within(dialog).getByRole('button', { name: '保留草稿并离开' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '放弃草稿并离开' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '取消' })).toBeInTheDocument()
    fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(choices).toEqual(['keep'])
    expect(readDeliverableDraft(USER, C.workspaceId, C.deliverableId)).not.toBeNull()
    await waitFor(() => expect(trigger).toHaveFocus())

    // 保留草稿并离开：回调 keep，草稿保留，已保存数据不变
    fireEvent.click(trigger)
    dialog = await screen.findByRole('dialog', { name: '离开确认' })
    fireEvent.click(within(dialog).getByRole('button', { name: '保留草稿并离开' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(choices).toEqual(['keep', 'keep'])
    expect(readDeliverableDraft(USER, C.workspaceId, C.deliverableId)).not.toBeNull()
    expect(subSnapshot(C.workspaceId)).toEqual(cBefore)
    expect(subSnapshot(E.workspaceId)).toEqual(eBefore)

    // 放弃草稿并离开：回调 discard，仅清当前工作区草稿；其他工作区草稿与已保存成果/版本/工作区 ID 不变
    fireEvent.click(trigger)
    dialog = await screen.findByRole('dialog', { name: '离开确认' })
    fireEvent.click(within(dialog).getByRole('button', { name: '放弃草稿并离开' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(choices).toEqual(['keep', 'keep', 'discard'])
    expect(readDeliverableDraft(USER, C.workspaceId, C.deliverableId)).toBeNull()
    expect(readDeliverableDraft(USER, E.workspaceId, E.deliverableId)).not.toBeNull()
    expect(subSnapshot(C.workspaceId)).toEqual(cBefore)
    expect(subSnapshot(E.workspaceId)).toEqual(eBefore)
    await waitFor(() => expect(trigger).toHaveFocus())
  }, SLOW_QEMU_TIMEOUT_MS)

  it('enabled=false（只读场景）时不弹确认直接执行且不读取/不删除草稿', async () => {
    bootstrapWorkbenchDemoStorage({ storage: window.localStorage })
    writeDeliverableDraft(USER, {
      workspaceId: C.workspaceId,
      deliverableId: C.deliverableId,
      baseVersionId: C.versionId,
      baseVersionNumber: 1,
      content: { kind: 'markdown', markdown: '只读遗留草稿' },
      updatedAt: '2026-03-12T00:00:00.000Z',
    })
    const choices: UnsavedDraftsLeaveChoice[] = []
    render(<GuardHarness onChoice={(choice) => choices.push(choice)} enabled={false} />)
    fireEvent.click(screen.getByTestId('leave-trigger'))
    expect(choices).toEqual(['keep'])
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(readDeliverableDraft(USER, C.workspaceId, C.deliverableId)).not.toBeNull()
    // 清理导入使用
    deleteDeliverableDraft(USER, C.workspaceId, C.deliverableId)
  })
})
