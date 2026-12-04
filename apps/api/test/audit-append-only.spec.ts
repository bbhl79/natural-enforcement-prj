// 审计表只追加。触发器在临时库上断言，不删除共享开发库里的审计行。
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTempDatabase, migrateDatabase, openPrisma } from './seed-harness.js'

describe('审计表只追加', () => {
  const ctx: { url?: string; drop?: () => Promise<void> } = {}

  beforeAll(async () => {
    const created = await createTempDatabase()
    ctx.url = created.url
    ctx.drop = created.drop
    const migrated = await migrateDatabase(created.url)
    if (migrated.code !== 0) throw new Error(migrated.stderr || migrated.stdout)
  }, 180_000)

  afterAll(async () => {
    await ctx.drop?.()
  }, 60_000)

  it('所有者也不能 UPDATE、DELETE 或 TRUNCATE', async () => {
    const db = openPrisma(ctx.url!)
    try {
      const owner = await db.$queryRaw<{ tableowner: string; me: string }[]>`
        SELECT t.tableowner, current_user AS me
        FROM pg_tables t
        WHERE t.schemaname = 'public' AND t.tablename = 'AuditRecord'`
      expect(owner[0]?.tableowner).toBe(owner[0]?.me)
      await db.$executeRaw`
        INSERT INTO "AuditRecord" ("id", "eventType", "success")
        VALUES ('probe-audit-1', 'probe', true)`
      await expect(
        db.$executeRaw`UPDATE "AuditRecord" SET "success" = false WHERE false`,
      ).rejects.toThrow(/append-only/)
      await expect(db.$executeRaw`UPDATE "AuditRecord" SET "success" = false`).rejects.toThrow(
        /append-only/,
      )
      await expect(db.$executeRaw`DELETE FROM "AuditRecord"`).rejects.toThrow(/append-only/)
      await expect(db.$executeRawUnsafe('TRUNCATE "AuditRecord"')).rejects.toThrow(/append-only/)
      expect(await db.auditRecord.count()).toBe(1)
      const row = await db.auditRecord.findUnique({ where: { id: 'probe-audit-1' } })
      expect(row?.success).toBe(true)
    } finally {
      await db.$disconnect()
    }
  }, 60_000)
})
