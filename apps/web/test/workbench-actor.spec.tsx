// 演示身份、列表上下文与缓存失效（#199 / 规格 §3、§5）：
// sessionStorage 中只存演示 userId；缺省/非法回退主管；切换身份只失效工作台缓存标签、
// 不重置其它 API 缓存；登出清理不动认证键；切换器展示 3 个种子身份与角色标识。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { WORKBENCH_ACTOR_IDS, WORKBENCH_SEED_ACTORS } from '../src/workbench/seeds.js'
import {
  clearDemoActor,
  findDemoActor,
  readDemoActorId,
  resolveDemoActor,
  writeDemoActorId,
} from '../src/workbench/actor.js'
import {
  clearAllWorkbenchListContexts,
  clearWorkbenchListContext,
  listContextStorageKey,
  readWorkbenchListContext,
  writeWorkbenchListContext,
} from '../src/workbench/list-context.js'
import {
  WORKBENCH_CACHE_TAGS,
  clearWorkbenchSessionForLogout,
  invalidateWorkbenchCaches,
  onDemoActorSwitched,
} from '../src/workbench/actor-session.js'
import { WorkbenchActorSwitcher } from '../src/workbench/WorkbenchActorSwitcher.js'
import { DEMO_ACTOR_KEY } from '../src/workbench/storage.js'
import { neApi } from '../src/api.js'
import type { AppDispatch } from '../src/store.js'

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

afterEach(() => {
  cleanup()
  window.sessionStorage.clear()
  window.localStorage.clear()
})

describe('演示身份存储（sessionStorage）', () => {
  it('缺省或非法值回退默认主管；有效值返回对应办案人员', () => {
    const session = new MemoryStorage()
    expect(resolveDemoActor(session)).toEqual(WORKBENCH_SEED_ACTORS.supervisor)
    expect(readDemoActorId(session)).toBeNull()

    session.setItem(DEMO_ACTOR_KEY, WORKBENCH_ACTOR_IDS.handler1)
    expect(resolveDemoActor(session)).toEqual(WORKBENCH_SEED_ACTORS.handler1)
    expect(readDemoActorId(session)).toBe(WORKBENCH_ACTOR_IDS.handler1)

    session.setItem(DEMO_ACTOR_KEY, 'not-a-seed-user')
    expect(resolveDemoActor(session)).toEqual(WORKBENCH_SEED_ACTORS.supervisor)
    expect(readDemoActorId(session)).toBeNull()

    session.setItem(DEMO_ACTOR_KEY, JSON.stringify({ id: WORKBENCH_ACTOR_IDS.handler2 }))
    expect(resolveDemoActor(session)).toEqual(WORKBENCH_SEED_ACTORS.supervisor)
    expect(readDemoActorId(session)).toBeNull()
  })

  it('新标签页（全新 sessionStorage）默认主管', () => {
    const tabA = new MemoryStorage()
    writeDemoActorId(WORKBENCH_ACTOR_IDS.handler2, tabA)
    expect(resolveDemoActor(tabA).id).toBe(WORKBENCH_ACTOR_IDS.handler2)
    const tabB = new MemoryStorage()
    expect(resolveDemoActor(tabB).id).toBe(WORKBENCH_ACTOR_IDS.supervisor)
    expect(tabB.getItem(DEMO_ACTOR_KEY)).toBeNull()
  })

  it('只写入演示 UUID 字符串（不写对象/令牌）；未知身份拒绝写入且不改变现值', () => {
    const session = new MemoryStorage()
    writeDemoActorId(WORKBENCH_ACTOR_IDS.handler1, session)
    expect(session.getItem(DEMO_ACTOR_KEY)).toBe(WORKBENCH_ACTOR_IDS.handler1)
    expect(session.getItem(DEMO_ACTOR_KEY)).not.toContain('accessToken')

    expect(() => writeDemoActorId('a0000000-0000-4000-8000-000000000099', session)).toThrow()
    expect(() => writeDemoActorId('not-a-uuid', session)).toThrow()
    expect(session.getItem(DEMO_ACTOR_KEY)).toBe(WORKBENCH_ACTOR_IDS.handler1)

    clearDemoActor(session)
    expect(session.getItem(DEMO_ACTOR_KEY)).toBeNull()
    expect(resolveDemoActor(session).id).toBe(WORKBENCH_ACTOR_IDS.supervisor)
  })

  it('findDemoActor 只识别 3 个种子演示用户', () => {
    expect(findDemoActor(WORKBENCH_ACTOR_IDS.supervisor)?.demoRole).toBe('supervisor')
    expect(findDemoActor(WORKBENCH_ACTOR_IDS.handler1)?.demoRole).toBe('handler')
    expect(findDemoActor(WORKBENCH_ACTOR_IDS.handler2)?.demoRole).toBe('handler')
    expect(findDemoActor('')).toBeUndefined()
    expect(findDemoActor('other')).toBeUndefined()
  })
})

describe('工作台列表上下文按 userId 隔离（sessionStorage）', () => {
  it('读写清除互不干扰用户，且只存在 sessionStorage', () => {
    const session = new MemoryStorage()
    writeWorkbenchListContext(WORKBENCH_ACTOR_IDS.supervisor, '/workbench?view=all&page=2', session)
    writeWorkbenchListContext(WORKBENCH_ACTOR_IDS.handler1, '/workbench?quick=mine', session)
    expect(listContextStorageKey(WORKBENCH_ACTOR_IDS.handler1)).toBe(
      `ne:workbench-demo:v1:list-context:${WORKBENCH_ACTOR_IDS.handler1}`,
    )
    expect(readWorkbenchListContext(WORKBENCH_ACTOR_IDS.supervisor, session)).toBe(
      '/workbench?view=all&page=2',
    )
    expect(readWorkbenchListContext(WORKBENCH_ACTOR_IDS.handler1, session)).toBe(
      '/workbench?quick=mine',
    )
    expect(readWorkbenchListContext(WORKBENCH_ACTOR_IDS.handler2, session)).toBeNull()

    clearWorkbenchListContext(WORKBENCH_ACTOR_IDS.supervisor, session)
    expect(readWorkbenchListContext(WORKBENCH_ACTOR_IDS.supervisor, session)).toBeNull()
    expect(readWorkbenchListContext(WORKBENCH_ACTOR_IDS.handler1, session)).toBe(
      '/workbench?quick=mine',
    )

    session.setItem('unrelated', 'keep')
    clearAllWorkbenchListContexts(session)
    expect(readWorkbenchListContext(WORKBENCH_ACTOR_IDS.handler1, session)).toBeNull()
    expect(session.getItem('unrelated')).toBe('keep')
    expect(window.localStorage.getItem(DEMO_ACTOR_KEY)).toBeNull()
  })
})

describe('切换演示身份与缓存失效', () => {
  it('写入新身份、清除旧/新用户列表上下文，并只 dispatch 工作台标签失效（不 resetApiState）', () => {
    const session = new MemoryStorage()
    writeDemoActorId(WORKBENCH_ACTOR_IDS.supervisor, session)
    writeWorkbenchListContext(WORKBENCH_ACTOR_IDS.supervisor, '/workbench?page=2', session)
    writeWorkbenchListContext(WORKBENCH_ACTOR_IDS.handler1, '/workbench?q=old', session)
    writeWorkbenchListContext(WORKBENCH_ACTOR_IDS.handler2, '/workbench?view=closed', session)
    session.setItem('unrelated-session-key', 'keep')

    const dispatch = vi.fn()
    const result = onDemoActorSwitched(
      dispatch as unknown as AppDispatch,
      WORKBENCH_ACTOR_IDS.handler1,
      { sessionStorage: session },
    )
    expect(result).toEqual({
      previousActorId: WORKBENCH_ACTOR_IDS.supervisor,
      nextActorId: WORKBENCH_ACTOR_IDS.handler1,
    })
    expect(session.getItem(DEMO_ACTOR_KEY)).toBe(WORKBENCH_ACTOR_IDS.handler1)
    expect(readWorkbenchListContext(WORKBENCH_ACTOR_IDS.supervisor, session)).toBeNull()
    expect(readWorkbenchListContext(WORKBENCH_ACTOR_IDS.handler1, session)).toBeNull()
    // 其他用户的上下文与无关会话键不受影响
    expect(readWorkbenchListContext(WORKBENCH_ACTOR_IDS.handler2, session)).toBe(
      '/workbench?view=closed',
    )
    expect(session.getItem('unrelated-session-key')).toBe('keep')

    expect(dispatch).toHaveBeenCalledTimes(1)
    const action = dispatch.mock.calls[0]?.[0] as { type: string; payload?: unknown }
    expect(action.type).toContain('invalidateTags')
    expect(action.payload).toEqual([...WORKBENCH_CACHE_TAGS])
    expect([...WORKBENCH_CACHE_TAGS]).toEqual(['WorkbenchActor', 'WorkbenchRecords'])
    const actionTypes = dispatch.mock.calls.map((call) => String((call[0] as { type?: unknown }).type))
    expect(actionTypes.some((type) => type.includes('resetApiState'))).toBe(false)
  })

  it('非法目标身份抛错且不改写当前身份、不清除上下文', () => {
    const session = new MemoryStorage()
    writeDemoActorId(WORKBENCH_ACTOR_IDS.handler2, session)
    writeWorkbenchListContext(WORKBENCH_ACTOR_IDS.handler2, '/workbench?q=x', session)
    expect(() =>
      onDemoActorSwitched(undefined, 'a0000000-0000-4000-8000-000000000099', {
        sessionStorage: session,
      }),
    ).toThrow()
    expect(session.getItem(DEMO_ACTOR_KEY)).toBe(WORKBENCH_ACTOR_IDS.handler2)
    expect(readWorkbenchListContext(WORKBENCH_ACTOR_IDS.handler2, session)).toBe('/workbench?q=x')
  })

  it('invalidateWorkbenchCaches 仅失效 WorkbenchActor / WorkbenchRecords 标签', () => {
    const dispatch = vi.fn()
    invalidateWorkbenchCaches(dispatch as unknown as AppDispatch)
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(dispatch).toHaveBeenCalledWith(
      neApi.util.invalidateTags(['WorkbenchActor', 'WorkbenchRecords']),
    )
  })

  it('登出清理移除 actor 键与全部工作台列表上下文，不触碰认证/其他会话键', () => {
    const session = new MemoryStorage()
    session.setItem('ne.loginName', '13900001111')
    session.setItem('ne:auth:return-to:business', '/workbench?quick=mine')
    session.setItem('unrelated', 'keep')
    writeDemoActorId(WORKBENCH_ACTOR_IDS.handler1, session)
    writeWorkbenchListContext(WORKBENCH_ACTOR_IDS.handler1, '/workbench?page=1', session)
    writeWorkbenchListContext(WORKBENCH_ACTOR_IDS.supervisor, '/workbench?view=all', session)

    clearWorkbenchSessionForLogout({ sessionStorage: session })
    expect(session.getItem(DEMO_ACTOR_KEY)).toBeNull()
    expect(readWorkbenchListContext(WORKBENCH_ACTOR_IDS.handler1, session)).toBeNull()
    expect(readWorkbenchListContext(WORKBENCH_ACTOR_IDS.supervisor, session)).toBeNull()
    expect(session.getItem('ne.loginName')).toBe('13900001111')
    expect(session.getItem('ne:auth:return-to:business')).toBe('/workbench?quick=mine')
    expect(session.getItem('unrelated')).toBe('keep')
  })
})

describe('WorkbenchActorSwitcher 演示身份切换器', () => {
  it('展示 3 个种子演示用户的姓名与主管/办案人员标识，默认选中主管', () => {
    const onChange = vi.fn()
    render(<WorkbenchActorSwitcher onChange={onChange} />)
    const group = screen.getByRole('radiogroup', { name: '演示身份' })
    expect(group).toBeInTheDocument()
    const radios = screen.getAllByRole('radio')
    expect(radios).toHaveLength(3)
    expect(screen.getByText('林海涛（主管）')).toBeInTheDocument()
    expect(screen.getByText('周敏（办案人员）')).toBeInTheDocument()
    expect(screen.getByText('吴磊（办案人员）')).toBeInTheDocument()
    const supervisorRadio = screen.getByRole('radio', { name: '林海涛（主管）' })
    expect(supervisorRadio).toBeChecked()
    expect(screen.queryByText(/CurrentUser/)).toBeNull()
  })

  it('受控 value 指定当前身份；点击其他卡片只回调 onChange（不直接写存储）', () => {
    const onChange = vi.fn()
    render(<WorkbenchActorSwitcher value={WORKBENCH_ACTOR_IDS.handler2} onChange={onChange} />)
    expect(screen.getByRole('radio', { name: '吴磊（办案人员）' })).toBeChecked()
    fireEvent.click(screen.getByRole('radio', { name: '周敏（办案人员）' }))
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(WORKBENCH_ACTOR_IDS.handler1)
    expect(window.sessionStorage.getItem(DEMO_ACTOR_KEY)).toBeNull()
  })

  it('未传 value 时读取 sessionStorage 当前身份；支持自定义 actors 与 label', () => {
    window.sessionStorage.setItem(DEMO_ACTOR_KEY, WORKBENCH_ACTOR_IDS.handler1)
    const onChange = vi.fn()
    render(
      <WorkbenchActorSwitcher
        label="切换身份"
        actors={[WORKBENCH_SEED_ACTORS.handler1]}
        onChange={onChange}
      />,
    )
    expect(screen.getByRole('radiogroup', { name: '切换身份' })).toBeInTheDocument()
    const radio = screen.getByRole('radio', { name: '周敏（办案人员）' })
    expect(radio).toBeChecked()
  })
})
