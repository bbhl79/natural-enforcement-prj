import { useCallback, useEffect, useState } from 'react'
import { Button } from 'antd'
import { ADMIN_SESSION_ROUTES } from '@ne/contracts'
import { resolveApiBaseUrl, useCurrentUserQuery } from '../api.js'
import { ConfirmAction } from '../ui/ConfirmAction.js'
import { ContentCard } from '../ui/ContentCard.js'
import { EmptyState } from '../ui/EmptyState.js'
import { ErrorNotice } from '../ui/ErrorNotice.js'
import { StatusTag } from '../ui/StatusTag.js'
import { authedFetch } from './authed-fetch.js'
import { STEP_UP_REQUIRED_TEXT, UNAVAILABLE_TEXT } from './failure.js'
import { useRejection } from './use-rejection.js'

interface LiveSession {
  portal: 'admin' | 'business'
  createdAt: string
  lastActivityAt: string
  absoluteExpiresAt: string
}

interface Person {
  loginName: string
  displayName: string
  lockedUntil: string | null
  sessions: LiveSession[]
}

function isPersonList(value: unknown): value is Person[] {
  return Array.isArray(value)
}

function actionPath(action: 'unlock' | 'revoke' | 'unbind', loginName: string): string {
  const route =
    action === 'unlock'
      ? ADMIN_SESSION_ROUTES.unlock
      : action === 'revoke'
        ? ADMIN_SESSION_ROUTES.revoke
        : ADMIN_SESSION_ROUTES.unbind
  return route.replace(':userId', encodeURIComponent(loginName))
}

export function SessionBoard({ fetchImpl = fetch }: { fetchImpl?: typeof fetch }) {
  const current = useCurrentUserQuery()
  const [people, setPeople] = useState<Person[]>([])
  const { error, stepUp, attempt, fail } = useRejection()

  const load = useCallback(async (): Promise<void> => {
    const response = await attempt(() =>
      authedFetch(fetchImpl, new URL(ADMIN_SESSION_ROUTES.list, resolveApiBaseUrl())),
    )
    if (!response) return
    const body = (await response.json().catch(() => null)) as { people?: unknown } | null
    if (!body || !isPersonList(body.people)) {
      fail(UNAVAILABLE_TEXT)
      return
    }
    setPeople(body.people)
  }, [attempt, fail, fetchImpl])

  useEffect(() => {
    void load()
  }, [load])

  // 动作成功后重新拉列表：锁定与在线会话是服务端算出来的，屏幕上的旧行不能当结果。
  const act = async (loginName: string, action: 'unlock' | 'revoke' | 'unbind'): Promise<void> => {
    const response = await attempt(() =>
      authedFetch(fetchImpl, new URL(actionPath(action, loginName), resolveApiBaseUrl()), {
        method: 'POST',
      }),
    )
    if (!response) return
    await load()
  }

  const mine = current.data?.loginName
  return (
    <div data-testid="session-board" className="ne-stack">
      {stepUp ? (
        <div data-testid="session-step-up-required" className="ne-card ne-empty">
          {STEP_UP_REQUIRED_TEXT}
        </div>
      ) : null}
      {error ? <ErrorNotice testId="session-error">{error}</ErrorNotice> : null}
      <ContentCard
        title="会话与锁定"
        description="强制结束和解除绑定需要免问窗口；当前账号不能对自己执行这些动作。"
        extra={<span className="ne-muted">共 {people.length} 位用户</span>}
      >
        {people.length === 0 ? (
          <EmptyState>暂无在线会话</EmptyState>
        ) : (
          <div className="ne-table">
            <div className="ne-table__head">
              <span>用户</span>
              <span>锁定</span>
              <span>在线会话</span>
              <span>操作</span>
            </div>
            {people.map((person) => (
              <div
                key={person.loginName}
                className="ne-table__row"
                data-testid={`session-person-${person.loginName}`}
              >
                <div data-label="用户">
                  <div className="ne-table__primary">{person.loginName}</div>
                  <div className="ne-table__secondary">{person.displayName}</div>
                </div>
                <div data-label="锁定">
                  {person.lockedUntil === null ? (
                    <StatusTag tone="success">正常</StatusTag>
                  ) : (
                    <StatusTag tone="warning">锁定至 {person.lockedUntil}</StatusTag>
                  )}
                </div>
                <div className="ne-session-list" data-label="在线会话">
                  {person.sessions.length === 0 ? (
                    <span className="ne-muted">无在线会话</span>
                  ) : (
                    person.sessions.map((session) => (
                      <div key={`${person.loginName}-${session.portal}-${session.createdAt}`} className="ne-muted">
                        {session.portal === 'admin' ? '管理端' : '业务端'} · 最近活动 {session.lastActivityAt}
                      </div>
                    ))
                  )}
                </div>
                <div className="ne-table__cell--actions" data-label="操作">
                  {person.loginName === mine ? (
                    <span className="ne-muted">当前账号</span>
                  ) : (
                    <>
                      <ConfirmAction
                        testId="session-unlock"
                        okText="提前解锁"
                        title={`提前解锁「${person.displayName}」？`}
                        description="锁定立即解除，不必再等 15 分钟到期。"
                        onConfirm={() => void act(person.loginName, 'unlock')}
                      >
                        <Button data-testid="session-unlock" htmlType="button" size="small">
                          提前解锁
                        </Button>
                      </ConfirmAction>
                      <ConfirmAction
                        testId="session-revoke"
                        okText="强制结束"
                        title={`强制结束「${person.displayName}」的全部会话？`}
                        description="该用户在业务端与管理端的全部会话立即结束，需要重新登录。"
                        onConfirm={() => void act(person.loginName, 'revoke')}
                      >
                        <Button data-testid="session-revoke" htmlType="button" size="small" danger>
                          强制结束
                        </Button>
                      </ConfirmAction>
                      <ConfirmAction
                        testId="mfa-unbind"
                        okText="解除绑定"
                        title={`解除「${person.displayName}」的双因素绑定？`}
                        description="该用户的恢复码整组作废，全部会话结束，下次登录需要重新绑定动态口令。"
                        onConfirm={() => void act(person.loginName, 'unbind')}
                      >
                        <Button data-testid="mfa-unbind" htmlType="button" size="small">
                          解除绑定
                        </Button>
                      </ConfirmAction>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </ContentCard>
    </div>
  )
}