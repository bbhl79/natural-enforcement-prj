// 既有点位用例的登录。登录名只经 auth-testkit 从 NE_SEED_FIELD_LOGIN 读取。
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { signInField } from '@ne/auth-testkit'

export type FieldScope = {
  token: string
  scopeKind: 'orgAffiliation'
  scopeId: string
  orgId: string
}

export async function fieldScope(baseUrl: string): Promise<FieldScope> {
  const session = await signInField({
    baseUrl,
    database: process.env.DATABASE_URL ?? 'field',
    fetch: (input, init) => fetch(input, init),
    clock: { now: () => Date.now() },
    sessionDir: join(tmpdir(), 'ne-field-sessions'),
  })
  const scopes = await fetch(new URL('/auth/scopes', baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`), {
    headers: { authorization: `Bearer ${session.accessToken}` },
  })
  if (!scopes.ok) throw new Error(`作用域查询失败：HTTP ${scopes.status}`)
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
    token: session.accessToken,
    scopeKind: 'orgAffiliation',
    scopeId: scope.scopeId,
    orgId: org.orgId,
  }
}
