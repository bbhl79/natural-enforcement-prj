// 生产引导（规格 §19）。库里还没有任何用户才允许运行，成功后再运行就拒绝。
// 登录名和初始口令只从 NE_BOOTSTRAP_* 读，不从显示名生成，也不读 NE_SEED_*。
// 开发栈和 e2e 不调用这条命令。
import { randomUUID } from 'node:crypto'
import { CountingAuditFailure, type AuditFailure } from '../auth/audit-failure.js'
import { rejectLoginName } from '../identity/login-name.js'
import { createPasswordHasher, type PasswordHasher } from '../identity/password-hasher.js'
import { evaluatePassword } from '../identity/password-policy.js'
import { PrismaService } from '../prisma/prisma.service.js'

const ACCOUNTS = [
  {
    loginEnv: 'NE_BOOTSTRAP_SYSADMIN_LOGIN',
    passwordEnv: 'NE_BOOTSTRAP_SYSADMIN_PASSWORD',
    roleCode: 'sysadmin',
    displayName: '系统管理员',
  },
  {
    loginEnv: 'NE_BOOTSTRAP_SECADMIN_LOGIN',
    passwordEnv: 'NE_BOOTSTRAP_SECADMIN_PASSWORD',
    roleCode: 'secadmin',
    displayName: '安全管理员',
  },
  {
    loginEnv: 'NE_BOOTSTRAP_AUDITADMIN_LOGIN',
    passwordEnv: 'NE_BOOTSTRAP_AUDITADMIN_PASSWORD',
    roleCode: 'auditadmin',
    displayName: '审计管理员',
  },
] as const

class BootstrapRefused extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BootstrapRefused'
  }
}

type PlannedAccount = {
  login: string
  password: string
  roleCode: (typeof ACCOUNTS)[number]['roleCode']
  displayName: string
}

function readOperator(env: NodeJS.ProcessEnv): string | null {
  const value = env.NE_BOOTSTRAP_OPERATOR
  if (value === undefined || value === '') return null
  return value
}

function readAccounts(env: NodeJS.ProcessEnv): PlannedAccount[] {
  const accounts = ACCOUNTS.map((spec) => {
    const login = env[spec.loginEnv]
    const password = env[spec.passwordEnv]
    if (login === undefined || login === '') throw new BootstrapRefused(`缺少环境变量 ${spec.loginEnv}`)
    if (password === undefined || password === '') throw new BootstrapRefused(`缺少环境变量 ${spec.passwordEnv}`)
    const reason = rejectLoginName(login)
    if (reason) throw new BootstrapRefused(`${spec.loginEnv} ${reason}`)
    const evaluation = evaluatePassword(password, { tier: 'admin', history: [] })
    if (!evaluation.ok) throw new BootstrapRefused(`${spec.passwordEnv} 未达到管理档`)
    return { login, password, roleCode: spec.roleCode, displayName: spec.displayName }
  })
  if (new Set(accounts.map((account) => account.login)).size !== accounts.length) {
    throw new BootstrapRefused('三名登录名彼此重复')
  }
  return accounts
}

export async function runBootstrap(
  db: PrismaService,
  env: NodeJS.ProcessEnv,
  hasher: PasswordHasher = createPasswordHasher(),
  auditFailure: AuditFailure = new CountingAuditFailure(env.NE_BOOTSTRAP_AUDIT_FAIL === '1' ? 1 : 0),
): Promise<void> {
  const accounts = readAccounts(env)
  const sourceNote = readOperator(env)
  const hashes = new Map<string, string>()
  for (const account of accounts) {
    hashes.set(account.login, await hasher.hash(account.password))
  }
  const now = new Date()
  await db.$transaction(async (tx) => {
    if (auditFailure.failNext()) throw new Error('审计写入失败')
    const existing = await tx.user.count()
    if (existing > 0) throw new BootstrapRefused('库里已有用户，生产引导拒绝运行')
    const root = await tx.organization.findFirst({ where: { isRoot: true }, select: { id: true } })
    if (!root) throw new BootstrapRefused('根组织不存在')
    const roles = await tx.role.findMany({
      where: { code: { in: accounts.map((account) => account.roleCode) }, preset: true },
      select: { id: true, code: true },
    })
    const roleByCode = new Map(roles.map((role) => [role.code, role.id]))
    for (const account of accounts) {
      const roleId = roleByCode.get(account.roleCode)
      const passwordHash = hashes.get(account.login)
      if (!roleId || passwordHash === undefined) throw new BootstrapRefused(`预置角色不存在：${account.roleCode}`)
      const id = randomUUID()
      await tx.user.create({
        data: {
          id,
          loginName: account.login,
          displayName: account.displayName,
          enabled: true,
          passwordHash,
          mustChangePassword: true,
          passwordChangedAt: now,
          passwordMeetsAdminTier: true,
          totpSecret: null,
          affiliations: {
            create: {
              organizationId: root.id,
              dataScope: 'all',
              grants: { create: { roleId } },
            },
          },
        },
      })
      await tx.passwordHistory.create({ data: { userId: id, passwordHash, createdAt: now } })
    }
    await tx.auditRecord.create({
      data: {
        occurredAt: now,
        eventType: 'initialized',
        success: true,
        actorLogin: null,
        actorDisplay: null,
        targetLogin: null,
        targetDisplay: null,
        sourceNote,
        afterSnapshot: {
          users: accounts.map((account) => ({
            loginName: account.login,
            displayName: account.displayName,
            roleCode: account.roleCode,
          })),
        },
      },
    })
  })
}

async function main(): Promise<void> {
  const db = new PrismaService()
  try {
    await runBootstrap(db, process.env)
    console.log(JSON.stringify({ bootstrapped: true }))
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exitCode = 1
  } finally {
    await db.$disconnect()
  }
}

void main()
