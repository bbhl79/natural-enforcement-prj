// 可复用未保存成果草稿离开确认入口（#209 / SPEC §9.3，供 #211 确认转案、#212 线索结案接入）：
// - enabled 且当前用户+工作区存在合法成果草稿时，requestLeave 暂停并弹三选一确认；
// - 无草稿或只读（enabled=false）直接执行回调，不读取/不弹确认；
// - 「放弃草稿并离开」只清除当前工作区草稿后执行回调；「保留草稿并离开」原样执行；
// - 回调参数 choice 告知调用方是否已放弃草稿；已保存成果/版本/工作区 ID 始终沿用。
import { useCallback, useRef, useState } from 'react'
import {
  discardWorkspaceDeliverableDrafts,
  readWorkspaceDeliverableDrafts,
} from '../deliverable-drafts.js'

export type UnsavedDraftsLeaveChoice = 'keep' | 'discard'

export interface UseUnsavedDeliverableDraftsGuardOptions {
  readonly userId: string | null
  readonly workspaceId: string | null
  readonly enabled: boolean
  readonly onDraftsDiscarded?: (deliverableIds: readonly string[]) => void
}

export interface RequestLeaveOptions {
  readonly returnFocusTo?: HTMLElement | null
}

interface PendingLeave {
  readonly onProceed: (choice: UnsavedDraftsLeaveChoice) => void
  readonly returnFocusTo: HTMLElement | null
}

export interface UnsavedDeliverableDraftsGuard {
  readonly requestLeave: (
    onProceed: (choice: UnsavedDraftsLeaveChoice) => void,
    options?: RequestLeaveOptions,
  ) => void
  readonly modal: {
    readonly open: boolean
    readonly returnFocusTo: HTMLElement | null
    readonly onKeep: () => void
    readonly onDiscard: () => void
    readonly onCancel: () => void
  }
}

export function useUnsavedDeliverableDraftsGuard(
  options: UseUnsavedDeliverableDraftsGuardOptions,
): UnsavedDeliverableDraftsGuard {
  const { userId, workspaceId, enabled, onDraftsDiscarded } = options
  const [pending, setPending] = useState<PendingLeave | null>(null)
  const pendingRef = useRef<PendingLeave | null>(null)
  pendingRef.current = pending
  const discardedCallbackRef = useRef(onDraftsDiscarded)
  discardedCallbackRef.current = onDraftsDiscarded

  const requestLeave = useCallback(
    (onProceed: (choice: UnsavedDraftsLeaveChoice) => void, requestOptions?: RequestLeaveOptions) => {
      if (!enabled || userId === null || workspaceId === null) {
        onProceed('keep')
        return
      }
      const drafts = readWorkspaceDeliverableDrafts(userId, workspaceId)
      if (Object.keys(drafts).length === 0) {
        onProceed('keep')
        return
      }
      const active =
        typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null
      setPending({
        onProceed,
        returnFocusTo: requestOptions?.returnFocusTo ?? active,
      })
    },
    [enabled, userId, workspaceId],
  )

  const finish = useCallback(
    (choice: UnsavedDraftsLeaveChoice) => {
      const current = pendingRef.current
      if (current === null) return
      pendingRef.current = null
      setPending(null)
      if (choice === 'discard' && userId !== null && workspaceId !== null) {
        const discarded = discardWorkspaceDeliverableDrafts(userId, workspaceId)
        if (discarded.length > 0) discardedCallbackRef.current?.(discarded)
      }
      current.onProceed(choice)
    },
    [userId, workspaceId],
  )

  const cancel = useCallback(() => {
    pendingRef.current = null
    setPending(null)
  }, [])

  return {
    requestLeave,
    modal: {
      open: pending !== null,
      returnFocusTo: pending?.returnFocusTo ?? null,
      onKeep: () => finish('keep'),
      onDiscard: () => finish('discard'),
      onCancel: cancel,
    },
  }
}
