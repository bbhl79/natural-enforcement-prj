// 会话与锁定屏（#176，规格 §22）。每条会话一行：端、建立时间、最近活动、绝对到期；
// 用户、锁定、操作三列跨这名用户的全部会话行。时间按本机时区显示，不把原始 ISO 串给人看。
import { useCallback, useEffect, useState, type CSSProperties } from 'react'
import { Button } from 'antd'
import { ADMIN_SESSION_ROUTES } from '@ne/contracts'
import { resolveApiBaseUrl, useCurrentUserQuery } from '../api.js'
import { formatLocalTime } from '../lib/format.js'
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

/** 一条会话在表里占一行；用户、锁定、操作三列跨这名用户的全部会话行。 */
function sessionKey(person: Person, session: LiveSession): string {
  return `${person.loginName}-${session.portal}-${session.createdAt}`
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
          <div className="ne-table ne-table--sessions">
            <div className="ne-table__head">
              <span>用户</span>
              <span>锁定</span>
              <span>端</span>
              <span>建立时间</span>
              <span>最近活动</span>
              <span>绝对到期</span>
              <span>操作</span>
            </div>
            {people.map((person) => (
              <div
                key={person.loginName}
                className="ne-table__row"
                data-testid={`session-person-${person.loginName}`}
                style={{ '--ne-session-rows': Math.max(1, person.sessions.length) } as CSSProperties}
              >
                <div className="ne-session__person" data-label="用户">
                  <div className="ne-table__primary">{person.loginName}</div>
                  <div className="ne-table__secondary">{person.displayName}</div>
                </div>
                <div className="ne-session__lock" data-label="锁定">
                  {person.lockedUntil === null ? (
                    <StatusTag tone="success">正常</StatusTag>
                  ) : (
                    <>
                      <StatusTag tone="warning">已锁定</StatusTag>
                      <div className="ne-table__secondary">至 {formatLocalTime(person.lockedUntil)}</div>
                    </>
                  )}
                </div>
                {person.sessions.length === 0 ? (
                  <div className="ne-session__none" data-label="在线会话">
                    <span className="ne-muted">无在线会话</span>
                  </div>
                ) : (
                  person.sessions.flatMap((session) => {
                    const key = sessionKey(person, session)
                    return [
                      <div key={`${key}-portal`} data-label="端">
                        {session.portal === 'admin' ? '管理端' : '业务端'}
                      </div>,
                      <div key={`${key}-created`} data-label="建立时间">
                        {formatLocalTime(session.createdAt)}
                      </div>,
                      <div key={`${key}-activity`} data-label="最近活动">
                        {formatLocalTime(session.lastActivityAt)}
                      </div>,
                      <div key={`${key}-expires`} data-label="绝对到期">
                        {formatLocalTime(session.absoluteExpiresAt)}
                      </div>,
                    ]
                  })
                )}
                <div className="ne-table__cell--actions ne-session__actions" data-label="操作">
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