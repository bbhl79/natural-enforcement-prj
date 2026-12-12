// 两条旅程并发跑时互不影响（#180 验收 50 后半）。
//
// 同一个 run 里并行执行两段互不重叠的动作：各自建自己的组织与用户。
// 断言两边的登录名、组织名与结果各自独立，谁也没覆盖谁。
// 登录名按本 run 派生（139 号段），不写死种子手机号，也不写死另一组字面登录名。
import { randomUUID } from 'node:crypto'
import { expect, test, type APIRequestContext } from '@playwright/test'
import { ADMIN_USER_ROUTES, ORGANIZATION_ROUTES } from '@ne/contracts'
import { API_BASE, RUN_ID } from '../common.js'
import { journeyLogin, nextJourneyLogin } from '../../src/journey-login.js'
import { seedAdminSession } from './seed-admin.js'

const FIELD_PASSWORD = 'Field-Pass1!'

interface JourneyObject {
  readonly organizationName: string
  readonly organizationId: string
  readonly loginName: string
  readonly userId: string
}

test('两条旅程并发时互不影响：登录名、组织名与结果各自独立', async ({ page }) => {
  const sysadmin = await seedAdminSession(page, 'sysadmin')
  const request = page.request
  const rootId = await rootOrganizationId(request, sysadmin.accessToken)
  const taken = await takenLoginNames(request, sysadmin.accessToken)

  const first = nextJourneyLogin(journeyLogin(RUN_ID, 7), (candidate) => taken.has(candidate))
  const second = nextJourneyLogin(journeyLogin(RUN_ID, 8), (candidate) => taken.has(candidate))
  if (!first || !second) throw new Error('139 段没有可用登录名')

  // 两段动作并行跑：各自建自己的组织与用户。
  const [a, b] = await Promise.all([
    createJourneyObject(request, sysadmin.accessToken, rootId, `${RUN_ID}-a-${randomUUID().slice(0, 8)}`, first),
    createJourneyObject(request, sysadmin.accessToken, rootId, `${RUN_ID}-b-${randomUUID().slice(0, 8)}`, second),
  ])

  expect(a.loginName).not.toBe(b.loginName)
  expect(a.organizationName).not.toBe(b.organizationName)
  expect(a.organizationId).not.toBe(b.organizationId)
  expect(a.userId).not.toBe(b.userId)

  // 两段都真的建成：组织与用户各在自己的名字上，谁也没把谁覆盖掉。
  const organizations = await organizationNames(request, sysadmin.accessToken)
  expect(organizations).toContain(a.organizationName)
  expect(organizations).toContain(b.organizationName)
  const users = await loginNames(request, sysadmin.accessToken)
  expect(users).toContain(a.loginName)
  expect(users).toContain(b.loginName)
})

/** 一段旅程派生出来的对象：自己的组织与自己的用户。 */
async function createJourneyObject(
  request: APIRequestContext,
  accessToken: string,
  parentId: string,
  organizationName: string,
  loginName: string,
): Promise<JourneyObject> {
  const authorization = { authorization: `Bearer ${accessToken}` }
  const organization = await request.post(`${API_BASE}${ORGANIZATION_ROUTES.base}`, {
    headers: authorization,
    data: { displayName: organizationName, parentId },
  })
  if (organization.status() !== 201 && organization.status() !== 200) {
    throw new Error(`建组织失败：HTTP ${organization.status()}`)
  }
  const organizationBody = (await organization.json()) as { id?: string }
  if (!organizationBody.id) throw new Error('建组织没有返回标识')

  const user = await request.post(`${API_BASE}${ADMIN_USER_ROUTES.create}`, {
    headers: authorization,
    data: { loginName, displayName: `${RUN_ID}${loginName.slice(-4)}`, password: FIELD_PASSWORD },
  })
  if (user.status() !== 201 && user.status() !== 200) {
    throw new Error(`建用户失败：HTTP ${user.status()}`)
  }
  const userBody = (await user.json()) as { id?: string; loginName?: string }
  if (userBody.loginName !== loginName || !userBody.id) throw new Error('建用户返回的登录名不对')

  return {
    organizationName,
    organizationId: organizationBody.id,
    loginName,
    userId: userBody.id,
  }
}

async function rootOrganizationId(
  request: APIRequestContext,
  accessToken: string,
): Promise<string> {
  const listed = await request.get(`${API_BASE}${ORGANIZATION_ROUTES.base}`, {
    headers: { authorization: `Bearer ${accessToken}` },
  })
  if (listed.status() !== 200) throw new Error(`组织列表失败：HTTP ${listed.status()}`)
  const body = (await listed.json()) as { organizations?: { id?: string; isRoot?: boolean }[] }
  const root = body.organizations?.find((item) => item.isRoot)
  if (!root?.id) throw new Error('根组织不在列表里')
  return root.id
}

async function organizationNames(
  request: APIRequestContext,
  accessToken: string,
): Promise<string[]> {
  const listed = await request.get(`${API_BASE}${ORGANIZATION_ROUTES.base}`, {
    headers: { authorization: `Bearer ${accessToken}` },
  })
  if (listed.status() !== 200) throw new Error(`组织列表失败：HTTP ${listed.status()}`)
  const body = (await listed.json()) as { organizations?: { displayName?: string }[] }
  return (body.organizations ?? []).map((item) => item.displayName ?? '')
}

async function loginNames(request: APIRequestContext, accessToken: string): Promise<string[]> {
  const listed = await request.get(`${API_BASE}${ADMIN_USER_ROUTES.list}`, {
    headers: { authorization: `Bearer ${accessToken}` },
  })
  if (listed.status() !== 200) throw new Error(`用户列表失败：HTTP ${listed.status()}`)
  const body = (await listed.json()) as { users?: { loginName?: string }[] }
  return (body.users ?? []).map((item) => item.loginName ?? '')
}

async function takenLoginNames(
  request: APIRequestContext,
  accessToken: string,
): Promise<Set<string>> {
  return new Set(await loginNames(request, accessToken))
}
