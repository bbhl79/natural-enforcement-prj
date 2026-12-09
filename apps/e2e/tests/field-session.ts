// 阶段 2 业务请求的登录态（#166）。
// 登录名只经 @ne/auth-testkit 从 NE_SEED_FIELD_LOGIN 读取；作用域来自 GET /auth/scopes。
// 执行器不接收 JWT_SECRET 或数据库地址，这里也不读它们。
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { APIRequestContext } from '@playwright/test'
import { AUTH_ROUTES, ORG_ID_HEADER, SCOPE_ID_HEADER, SCOPE_KIND_HEADER } from '@ne/contracts'
import { signInField } from '@ne/auth-testkit'
import { API_BASE, RUN_ID } from './common.js'

export interface FieldScope {
  readonly scopeKind: 'orgAffiliation'
  readonly scopeId: string
  readonly orgId: string
}

export interface FieldSession {
  readonly accessToken: string
  readonly scope: FieldScope
}

export function authorizationHeader(accessToken: string): { readonly authorization: string } {
  return { authorization: `Bearer ${accessToken}` }
}

export function evidenceScopeHeaders(scope: FieldScope): Record<string, string> {
  return {
    [SCOPE_KIND_HEADER]: scope.scopeKind,
    [SCOPE_ID_HEADER]: scope.scopeId,
    [ORG_ID_HEADER]: scope.orgId,
  }
}

let cached: Promise<FieldSession> | undefined

export function signInFieldScope(request: APIRequestContext): Promise<FieldSession> {
  cached ??= establish(request)
  return cached
}

async function establish(request: APIRequestContext): Promise<FieldSession> {
  const sessionDir = await mkdtemp(join(tmpdir(), 'ne-e2e-field-'))
  const session = await signInField({
    baseUrl: API_BASE,
    database: RUN_ID,
    fetch: (input, init) => playwrightFetch(request, input, init),
    clock: { now: () => Date.now() },
    sessionDir,
  })
  const scopes = await request.get(`${API_BASE}${AUTH_ROUTES.scopes}`, {
    headers: authorizationHeader(session.accessToken),
  })
  if (scopes.status() !== 200) throw new Error(`作用域查询失败：HTTP ${scopes.status()}`)
  const body = (await scopes.json()) as {
    scopes?: {
      scopeKind?: string
      scopeId?: string
      dataScope?: string
      orgs?: { orgId?: string; displayName?: string }[]
    }[]
  }
  const scope = body.scopes?.find((item) => item.scopeKind === 'orgAffiliation' && item.dataScope === 'all')
  const org = scope?.orgs?.find((item) => item.displayName === '广州市规划和自然资源局') ?? scope?.orgs?.[0]
  if (!scope?.scopeId || !org?.orgId) throw new Error('种子一线用户没有可用的组织归属')
  return {
    accessToken: session.accessToken,
    scope: { scopeKind: 'orgAffiliation', scopeId: scope.scopeId, orgId: org.orgId },
  }
}

export async function playwrightFetch(
  request: APIRequestContext,
  input: string,
  init: { method: string; headers: Record<string, string>; body: string } | undefined,
): Promise<Response> {
  const response = await request.fetch(input, {
    method: init?.method,
    headers: init?.headers,
    data: init?.body,
  })
  const headers = new Headers()
  for (const [name, value] of Object.entries(response.headers())) {
    if (name.toLowerCase() === 'set-cookie') headers.append(name, value)
    else headers.set(name, value)
  }
  return new Response(Buffer.from(await response.body()), { status: response.status(), headers })
}
