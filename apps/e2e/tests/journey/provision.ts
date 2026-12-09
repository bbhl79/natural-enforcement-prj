// 阶段 3 临时用户只走公开管理接口（#180）。
// 系统管理员建组织和用户，安全管理员建归属、设数据范围，再打开免问窗口授角色。
import { randomUUID } from 'node:crypto'
import type { APIRequestContext, Page } from '@playwright/test'
import {
  ADMIN_AFFILIATION_ROUTES,
  ADMIN_ROLE_ROUTES,
  ADMIN_USER_ROUTES,
  ORGANIZATION_ROUTES,
  type DataScope,
  type PermissionId,
} from '@ne/contracts'
import { API_BASE, RUN_ID } from '../common.js'
import { journeyLogin, nextJourneyLogin } from '../../src/journey-login.js'
import { seedAdminSession } from './seed-admin.js'

const FIELD_PASSWORD = 'Field-Pass1!'

export interface ProvisionedPerson {
  readonly userId: string
  readonly loginName: string
  readonly password: string
  readonly organizationId: string
  readonly organizationName: string
  readonly affiliationId: string
  readonly roleCode: string
}

export interface ProvisionOptions {
  /** 临时角色的权限；缺省只给进入业务端。 */
  readonly permissions?: readonly PermissionId[]
  /** 归属建在根组织上并给全部数据范围；缺省建在本次新建的组织上、仅本人。 */
  readonly onRoot?: boolean
}

export async function provisionFieldUser(
  page: Page,
  userSequence: number,
  options: ProvisionOptions = {},
): Promise<ProvisionedPerson> {
  const request = page.request
  const sysadmin = await seedAdminSession(page, 'sysadmin')
  const root = await rootOrganization(request, sysadmin.accessToken)
  const organizationName = options.onRoot ? root.displayName : `${RUN_ID}-${randomUUID().slice(0, 8)}`
  const organizationId = options.onRoot
    ? root.id
    : await createOrganization(request, sysadmin.accessToken, root.id, organizationName)
  const loginName = await unusedLogin(request, sysadmin.accessToken, userSequence)
  const userId = await createUser(request, sysadmin.accessToken, loginName, `${RUN_ID}u${userSequence}`)
  const secadmin = await seedAdminSession(page, 'secadmin')
  const roleCode = `j${userSequence}${RUN_ID.replace(/[^a-z0-9]/g, '').slice(0, 20)}`
  await createCustomRole(
    request,
    secadmin.accessToken,
    roleCode,
    `${RUN_ID}r${userSequence}`,
    options.permissions ?? ['business:enter'],
  )
  const affiliationId = await createAffiliation(
    request,
    secadmin.accessToken,
    userId,
    organizationId,
    options.onRoot ? 'all' : 'self',
    [],
  )
  // 授角色在免问窗口清单里：窗口未开时由帮手交一次动态口令打开。
  await seedAdminSession(page, 'secadmin', { stepUp: true })
  await grantRole(request, secadmin.accessToken, affiliationId, roleCode)
  return {
    userId,
    loginName,
    password: FIELD_PASSWORD,
    organizationId,
    organizationName,
    affiliationId,
    roleCode,
  }
}

async function rootOrganization(
  request: APIRequestContext,
  accessToken: string,
): Promise<{ id: string; displayName: string }> {
  const listed = await request.get(`${API_BASE}${ORGANIZATION_ROUTES.base}`, {
    headers: { authorization: `Bearer ${accessToken}` },
  })
  if (listed.status() !== 200) throw new Error(`组织列表失败：HTTP ${listed.status()}`)
  const body = (await listed.json()) as {
    organizations?: { id?: string; displayName?: string; isRoot?: boolean }[]
  }
  const root = body.organizations?.find((item) => item.isRoot)
  if (!root?.id || !root.displayName) throw new Error('根组织不在列表里')
  return { id: root.id, displayName: root.displayName }
}

async function createOrganization(
  request: APIRequestContext,
  accessToken: string,
  parentId: string,
  displayName: string,
): Promise<string> {
  const created = await request.post(`${API_BASE}${ORGANIZATION_ROUTES.base}`, {
    headers: { authorization: `Bearer ${accessToken}` },
    data: { displayName, parentId },
  })
  if (created.status() !== 201 && created.status() !== 200) {
    throw new Error(`建组织失败：HTTP ${created.status()}`)
  }
  const body = (await created.json()) as { id?: string }
  if (!body.id) throw new Error('建组织没有返回标识')
  return body.id
}

async function unusedLogin(
  request: APIRequestContext,
  accessToken: string,
  userSequence: number,
): Promise<string> {
  const listed = await request.get(`${API_BASE}${ADMIN_USER_ROUTES.list}`, {
    headers: { authorization: `Bearer ${accessToken}` },
  })
  if (listed.status() !== 200) throw new Error(`用户列表失败：HTTP ${listed.status()}`)
  const body = (await listed.json()) as { users?: { loginName?: string }[] }
  const taken = new Set((body.users ?? []).map((user) => user.loginName))
  const derived = journeyLogin(RUN_ID, userSequence)
  const loginName = nextJourneyLogin(derived, (candidate) => taken.has(candidate))
  if (!loginName) throw new Error('139 段没有可用登录名')
  return loginName
}

async function createUser(
  request: APIRequestContext,
  accessToken: string,
  loginName: string,
  displayName: string,
): Promise<string> {
  const created = await request.post(`${API_BASE}${ADMIN_USER_ROUTES.create}`, {
    headers: { authorization: `Bearer ${accessToken}` },
    data: { loginName, displayName, password: FIELD_PASSWORD },
  })
  if (created.status() !== 201 && created.status() !== 200) {
    throw new Error(`建用户失败：HTTP ${created.status()}`)
  }
  const body = (await created.json()) as { id?: string; loginName?: string }
  if (body.loginName !== loginName || !body.id) throw new Error('建用户返回的登录名不对')
  return body.id
}

async function createCustomRole(
  request: APIRequestContext,
  accessToken: string,
  code: string,
  displayName: string,
  permissions: readonly PermissionId[],
): Promise<void> {
  const created = await request.post(`${API_BASE}${ADMIN_ROLE_ROUTES.base}`, {
    headers: { authorization: `Bearer ${accessToken}` },
    data: {
      code,
      displayName,
      permissions,
      clearance: 'routine',
      categories: [],
    },
  })
  if (created.status() !== 201 && created.status() !== 200) {
    throw new Error(`建角色失败：HTTP ${created.status()}`)
  }
}

async function createAffiliation(
  request: APIRequestContext,
  accessToken: string,
  userId: string,
  organizationId: string,
  dataScope: DataScope,
  roleCodes: string[],
): Promise<string> {
  const created = await request.post(`${API_BASE}${ADMIN_AFFILIATION_ROUTES.create}`, {
    headers: { authorization: `Bearer ${accessToken}` },
    data: { userId, organizationId, dataScope, roleCodes },
  })
  if (created.status() !== 201 && created.status() !== 200) {
    throw new Error(`建归属失败：HTTP ${created.status()}`)
  }
  const body = (await created.json()) as { id?: string }
  if (!body.id) throw new Error('建归属没有返回标识')
  return body.id
}

async function grantRole(
  request: APIRequestContext,
  accessToken: string,
  affiliationId: string,
  roleCode: string,
): Promise<void> {
  const granted = await request.post(
    `${API_BASE}${ADMIN_AFFILIATION_ROUTES.grant.replace(':id', affiliationId)}`,
    {
      headers: { authorization: `Bearer ${accessToken}` },
      data: { roleCode },
    },
  )
  if (granted.status() !== 200 && granted.status() !== 201) {
    throw new Error(`授角色失败：HTTP ${granted.status()}`)
  }
}
