// 种子用户不被旅程改动（#180 验收 50 后半）。
//
// 四名种子用户只做登录复用：不锁定、不改密、不停用、不解绑、不改角色，
// 也不给它们堆未结束的会话。这条用例在旅程的写操作前后各取一次状态并比较：
// 口令、预置角色、启用状态与双因素绑定都必须一样。
//
// 口令没法读哈希，用「用原口令登录仍被接受」来证明没被改过；
// 绑定状态从 /auth/me 的 mfaBound 读（一线用户在互联网入口下还没有会话，
// 它的登录停在绑定步骤上，从这一步判定它未绑定）。
import { expect, test, type Page } from '@playwright/test'
import type { AdminPersona } from '@ne/auth-testkit'
import { ADMIN_USER_ROUTES, AUTH_ROUTES } from '@ne/contracts'
import { API_BASE } from '../common.js'
import { provisionFieldUser } from './provision.js'
import { seedAdminSession } from './seed-admin.js'

interface SeedUser {
  readonly loginName: string
  readonly password: string
  readonly portal: 'business' | 'admin'
  /** 管理端三员才有：读 /auth/me 的 mfaBound 要用它自己的会话。 */
  readonly persona?: AdminPersona
}

interface SeedSnapshot {
  readonly enabled: boolean
  readonly presetAdminRole: string | null
  readonly bound: boolean
  readonly passwordAccepted: boolean
}

test('旅程的写操作前后，四名种子用户的口令、预置角色、启用状态与绑定状态一致', async ({ page }) => {
  // 管理会话可能要现建（动态口令一格一格用），给足时间。
  test.slow()
  const users = seedUsers()

  const before = await captureSeedState(page, users)

  // 旅程里真正会动数据库的那些写操作：建组织、建用户、建角色、建归属、授角色。
  const person = await provisionFieldUser(page, 5)
  expect(person.loginName.startsWith('139')).toBe(true)

  const after = await captureSeedState(page, users)
  expect([...after.keys()].sort()).toEqual([...before.keys()].sort())
  for (const user of users) {
    expect(after.get(user.loginName), `${user.loginName} 的状态在旅程之后变了`).toEqual(
      before.get(user.loginName),
    )
  }
})

function seedUsers(): SeedUser[] {
  return [
    {
      loginName: required('NE_SEED_FIELD_LOGIN'),
      password: required('NE_SEED_FIELD_PASSWORD'),
      portal: 'business',
    },
    {
      loginName: required('NE_SEED_SYSADMIN_LOGIN'),
      password: required('NE_SEED_SYSADMIN_PASSWORD'),
      portal: 'admin',
      persona: 'sysadmin',
    },
    {
      loginName: required('NE_SEED_SECADMIN_LOGIN'),
      password: required('NE_SEED_SECADMIN_PASSWORD'),
      portal: 'admin',
      persona: 'secadmin',
    },
    {
      loginName: required('NE_SEED_AUDITADMIN_LOGIN'),
      password: required('NE_SEED_AUDITADMIN_PASSWORD'),
      portal: 'admin',
      persona: 'auditadmin',
    },
  ]
}

/**
 * 取四名种子用户此刻的状态：只读比较，不动它们。
 * 用户列表给启用状态与预置角色；原口令登录被接受才算口令没变；
 * /auth/me 的 mfaBound 给绑定状态。
 */
async function captureSeedState(
  page: Page,
  users: readonly SeedUser[],
): Promise<Map<string, SeedSnapshot>> {
  const request = page.request
  const sysadmin = await seedAdminSession(page, 'sysadmin')
  const listed = await request.get(`${API_BASE}${ADMIN_USER_ROUTES.list}`, {
    headers: { authorization: `Bearer ${sysadmin.accessToken}` },
  })
  if (listed.status() !== 200) throw new Error(`用户列表失败：HTTP ${listed.status()}`)
  const body = (await listed.json()) as {
    users?: { loginName?: string; enabled?: boolean; presetAdminRole?: string | null }[]
  }
  const rows = new Map((body.users ?? []).map((user) => [user.loginName ?? '', user]))

  const snapshot = new Map<string, SeedSnapshot>()
  for (const user of users) {
    const row = rows.get(user.loginName)
    if (!row) throw new Error(`用户列表里没有种子用户 ${user.loginName}`)

    // 口令只能靠原口令仍被接受来证明没被改过。
    const login = await request.post(`${API_BASE}${AUTH_ROUTES.login}`, {
      data: { loginName: user.loginName, password: user.password, portal: user.portal },
    })
    if (login.status() !== 200) {
      throw new Error(`${user.loginName} 用原口令登录被拒：HTTP ${login.status()}`)
    }
    const loginBody = (await login.json()) as { step?: string; accessToken?: string }

    let bound: boolean
    if (user.persona) {
      // 管理端三员：从它自己的会话读 /auth/me 的 mfaBound。
      bound = await mfaBoundOf(page, user.persona)
    } else if (loginBody.step === 'bindSecondFactor') {
      // 一线用户在互联网入口下还没有会话：登录停在绑定步骤，说明它还没绑定双因素。
      bound = false
    } else {
      // 直接建了会话（内网入口）：绑定状态看 /auth/me，随后把这条会话结束掉。
      if (!loginBody.accessToken) throw new Error(`${user.loginName} 的登录响应里没有会话`)
      bound = await mfaBoundWithToken(request, loginBody.accessToken)
      await request.post(`${API_BASE}${AUTH_ROUTES.logout}`, {
        headers: { authorization: `Bearer ${loginBody.accessToken}` },
        data: { portal: user.portal },
      })
    }

    snapshot.set(user.loginName, {
      enabled: row.enabled === true,
      presetAdminRole: row.presetAdminRole ?? null,
      bound,
      passwordAccepted: true,
    })
  }
  return snapshot
}

async function mfaBoundOf(page: Page, persona: AdminPersona): Promise<boolean> {
  // 安全管理员顺带把免问窗口开着：旅程里授角色要用它，别让旅程再单独交一次动态口令。
  const session = await seedAdminSession(page, persona, persona === 'secadmin' ? { stepUp: true } : {})
  return mfaBoundWithToken(page.request, session.accessToken)
}

async function mfaBoundWithToken(
  request: Page['request'],
  accessToken: string,
): Promise<boolean> {
  const me = await request.get(`${API_BASE}${AUTH_ROUTES.me}`, {
    headers: { authorization: `Bearer ${accessToken}` },
  })
  if (me.status() !== 200) throw new Error(`当前用户查询失败：HTTP ${me.status()}`)
  const body = (await me.json()) as { mfaBound?: boolean }
  return body.mfaBound === true
}

/** 种子值只从环境变量读，不在测试里写死登录名或口令。 */
function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`缺少 ${name}（种子值由 devenv 注入）`)
  return value
}
