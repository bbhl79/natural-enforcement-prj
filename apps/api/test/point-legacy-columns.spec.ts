// 点位与证据两列的迁移结果（#163 验收 16）。
// 迁移把旧行的所属组织回填成根、创建人留空，所属组织与安全标记改成不可空。
// 这条用例自己造一个迁移前的库，把那份迁移 SQL 跑一遍，看结果对不对；
// 另有一条对照当前库：两列不可空，种子造的旧行创建人为空、所属组织是根。
import { readFile } from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { INestApplication } from '@nestjs/common'
import { createApp } from '../src/bootstrap.js'
import { PrismaService } from '../src/prisma/prisma.service.js'
import { openPrisma } from './fixture-db.js'
import { createTempDatabase, migrateDatabase } from './seed-harness.js'

const MIGRATION = new URL(
  '../prisma/migrations/20261204172402_point_evidence_org_and_mark/migration.sql',
  import.meta.url,
)

const LEGACY_POINT = '迁移前点位'
const LEGACY_EVIDENCE = '迁移前证据'

const ctx: { app?: INestApplication } = {}

beforeAll(async () => {
  ctx.app = await createApp({ logger: false })
  await ctx.app.listen(0)
})

afterAll(async () => {
  await ctx.app?.close()
})

describe('迁移回填与列不可空', () => {
  it('迁移把旧行的所属组织回填成根、创建人留空，所属组织与安全标记改不可空', async () => {
    const created = await createTempDatabase()
    try {
      const migrated = await migrateDatabase(created.url)
      expect(migrated.code, migrated.stderr).toBe(0)
      const db = openPrisma(created.url)
      try {
        const roots = await db.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Organization" WHERE "isRoot"`
        const rootId = roots[0]?.id
        expect(rootId).toBeTruthy()

        // 回到迁移前的形状：这两张表还没有所属组织、创建人和安全标记。
        for (const table of ['EnforcementPoint', 'EvidenceRecord']) {
          for (const column of ['organizationId', 'createdById', 'clearance', 'categories']) {
            await db.$executeRawUnsafe(`ALTER TABLE "${table}" DROP COLUMN "${column}" CASCADE`)
          }
        }

        // 迁移前就有的两条记录：没有所属组织，也没有创建人。
        await db.$executeRawUnsafe(
          `INSERT INTO "EnforcementPoint" ("name", "location")
           VALUES ('${LEGACY_POINT}', ST_SetSRID(ST_Point(113.26, 23.12), 4326)::geography)`,
        )
        await db.$executeRawUnsafe(
          `INSERT INTO "EvidenceRecord" ("id", "bucket", "objectKey", "originalName", "contentType", "updatedAt")
           VALUES ('${LEGACY_EVIDENCE}', 'bucket', 'legacy/key', '旧证据.bin', 'application/octet-stream', CURRENT_TIMESTAMP)`,
        )

        // 跑那份迁移。文件里没有分号在字符串里，按分号拆开逐条执行。
        const sql = await readFile(MIGRATION, 'utf8')
        const statements = sql
          .split(';')
          .map((part) => part.trim())
          .filter((part) => part.length > 0)
        expect(statements.length).toBeGreaterThan(0)
        for (const statement of statements) {
          await db.$executeRawUnsafe(statement)
        }

        const points = await db.$queryRaw<
          Array<{ organizationId: string; createdById: string | null; clearance: string; categories: string[] }>
        >`SELECT "organizationId", "createdById", clearance, categories FROM "EnforcementPoint" WHERE name = ${LEGACY_POINT}`
        expect(points).toHaveLength(1)
        expect(points[0]?.organizationId).toBe(rootId)
        expect(points[0]?.createdById).toBeNull()
        expect(points[0]?.clearance).toBe('routine')
        expect(points[0]?.categories).toEqual([])

        const evidence = await db.$queryRaw<
          Array<{ organizationId: string; createdById: string | null; clearance: string }>
        >`SELECT "organizationId", "createdById", clearance FROM "EvidenceRecord" WHERE id = ${LEGACY_EVIDENCE}`
        expect(evidence).toHaveLength(1)
        expect(evidence[0]?.organizationId).toBe(rootId)
        expect(evidence[0]?.createdById).toBeNull()
        expect(evidence[0]?.clearance).toBe('routine')

        // 列不可空：所属组织与安全标记写不进空值。
        await expect(
          db.$executeRawUnsafe(
            `INSERT INTO "EnforcementPoint" ("name", "location", "organizationId", "clearance", "categories")
             VALUES ('空所属组织', NULL, NULL, 'routine', ARRAY[]::TEXT[])`,
          ),
        ).rejects.toThrow()
        await expect(
          db.$executeRawUnsafe(
            `INSERT INTO "EnforcementPoint" ("name", "location", "organizationId", "clearance", "categories")
             VALUES ('空等级', NULL, '${rootId}', NULL, ARRAY[]::TEXT[])`,
          ),
        ).rejects.toThrow()

        // 创建人留空是允许的：旧记录不回填，之后也不必回填。
        await db.$executeRawUnsafe(
          `INSERT INTO "EnforcementPoint" ("name", "location", "organizationId", "createdById", "clearance", "categories")
           VALUES ('无创建人', NULL, '${rootId}', NULL, 'routine', ARRAY[]::TEXT[])`,
        )
      } finally {
        await db.$disconnect()
      }
    } finally {
      await created.drop()
    }
  }, 180_000)

  it('当前库里这两列不可空，种子造的旧行创建人为空、所属组织是根', async () => {
    const db = ctx.app!.get(PrismaService)
    const columns = await db.$queryRaw<
      Array<{ table_name: string; column_name: string; is_nullable: string }>
    >`SELECT table_name, column_name, is_nullable
        FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name IN ('EnforcementPoint', 'EvidenceRecord')
         AND column_name IN ('organizationId', 'createdById', 'clearance')`
    const nullable = Object.fromEntries(
      columns.map((row) => [`${row.table_name}.${row.column_name}`, row.is_nullable]),
    )
    expect(nullable['EnforcementPoint.organizationId']).toBe('NO')
    expect(nullable['EnforcementPoint.clearance']).toBe('NO')
    // 创建人可以空：旧记录不回填。
    expect(nullable['EnforcementPoint.createdById']).toBe('YES')
    expect(nullable['EvidenceRecord.organizationId']).toBe('NO')
    expect(nullable['EvidenceRecord.clearance']).toBe('NO')
    expect(nullable['EvidenceRecord.createdById']).toBe('YES')

    const root = await db.organization.findFirstOrThrow({ where: { isRoot: true }, select: { id: true } })
    const legacy = await db.$queryRaw<Array<{ organizationId: string; createdById: string | null }>>`
      SELECT "organizationId", "createdById" FROM "EnforcementPoint" WHERE "createdById" IS NULL`
    expect(legacy.length, '种子应当造出没有创建人的旧点位').toBeGreaterThan(0)
    for (const row of legacy) expect(row.organizationId).toBe(root.id)
  })
})
