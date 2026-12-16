// 工作台 storage 事件接入（#215）：分类变更 → 精准失效 RTK Query 标签 → 通知页面订阅方。
// 不调用 resetApiState；不影响管理端、认证与其他业务缓存。
import { useEffect } from 'react'
import { neApi } from '../api.js'
import { useAppDispatch, type AppDispatch } from '../store.js'
import {
  classifyWorkbenchStorageEvent,
  publishWorkbenchStorageChange,
  workbenchTagsForStorageChange,
  type WorkbenchStorageChange,
  type WorkbenchStorageEventLike,
} from './multi-tab-sync.js'

export function applyWorkbenchStorageEvent(
  dispatch: AppDispatch | undefined,
  event: WorkbenchStorageEventLike,
): WorkbenchStorageChange | null {
  const change = classifyWorkbenchStorageEvent(event)
  if (change === null) return null
  const tags = workbenchTagsForStorageChange(change)
  if (dispatch && tags.length > 0) {
    dispatch(neApi.util.invalidateTags(tags))
  }
  publishWorkbenchStorageChange(change)
  return change
}

/** 权限写拒绝后刷新当前工作区与记录相关查询，使页面切换到只读/无权视图。 */
export function invalidateDeliverableAccessCaches(
  dispatch: AppDispatch,
  workspaceId: string,
): void {
  dispatch(
    neApi.util.invalidateTags([
      { type: 'WorkbenchRecords', id: 'records' },
      { type: 'WorkbenchRecords', id: `workspace:${workspaceId}` },
    ]),
  )
}

export function installWorkbenchStorageSync(
  dispatch: AppDispatch,
  target: Window = window,
): () => void {
  const listener = (event: StorageEvent): void => {
    applyWorkbenchStorageEvent(dispatch, event)
  }
  target.addEventListener('storage', listener)
  return () => target.removeEventListener('storage', listener)
}

export function useWorkbenchStorageSync(): void {
  const dispatch = useAppDispatch()
  useEffect(() => installWorkbenchStorageSync(dispatch), [dispatch])
}
