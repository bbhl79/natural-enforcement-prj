import { Injectable } from '@nestjs/common'
import type { CreateEnforcementPointResult, SecurityMark } from '@ne/contracts'
import type { AuditFailure } from '../auth/audit-failure.js'
import { PrismaService } from '../prisma/prisma.service.js'
import type { LatLng } from '../util/geo.js'

export type PointRow = {
  id: number
  name: string
  lat: number
  lng: number
  createdAt: Date
  organizationId: string
  createdById: string | null
  clearance: string
  categories: string[]
  organizationEnabled: boolean
}

export type NearbyRow = PointRow & { distance_m: number }

export type PointAffiliationRow = {
  id: string
  organizationId: string
  organizationEnabled: boolean
  dataScope: string
  /** 专班触达名单上被点名的组织，含后来停用的。缺省时按组织归属的数据范围。 */
  reachOrganizationIds?: readonly string[]
  roles: {
    id: string
    enabled: boolean
    clearance: string
    categories: string[]
    permissions: string[]
  }[]
}

export class DuplicateEnforcementPointNameError extends Error {
  constructor(name: string) {
    super(`执法点位名称已存在：${name}`)
    this.name = 'DuplicateEnforcementPointNameError'
  }
}

function isDuplicatePointNameError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const cause = (
    err as {
      meta?: {
        driverAdapterError?: {
          cause?: { originalCode?: string; constraint?: { index?: string } }
        }
      }
    }
  ).meta?.driverAdapterError?.cause
  return cause?.originalCode === '23505' && cause.constraint?.index === 'EnforcementPoint_name_key'
}

/**
 * 空间读写全部走 $queryRaw（Prisma client 不含 Unsupported 列）：
 * - geography(Point,4326) + ST_DWithin（geography 版第三参=米，bbox 比较走 GiST）
 * - 输出用 ST_Y/ST_X 拆坐标、ST_Distance 取米；原生 geography 列返回 WKB hex，不可直接 select
 */
@Injectable()
export class EnforcementPointRepo {
  constructor(private readonly db: PrismaService) {}

  async create(
    name: string,
    at: LatLng,
    owner: { organizationId: string; createdById: string | null; taskforceMembershipId?: string | null },
    mark: SecurityMark = { clearance: 'routine', categories: [] },
  ): Promise<CreateEnforcementPointResult> {
    const taskforceMembershipId = owner.taskforceMembershipId ?? null
    let rows: { id: number }[]
    try {
      rows = await this.db.$queryRaw<{ id: number }[]>`
        INSERT INTO "EnforcementPoint"
          ("name", "location", "organizationId", "createdById", "clearance", "categories", "taskforceMembershipId")
        VALUES (
          ${name},
          ST_SetSRID(ST_Point(${at.lng}, ${at.lat}), 4326)::geography,
          ${owner.organizationId},
          ${owner.createdById},
          ${mark.clearance},
          ${[...mark.categories]}::TEXT[],
          ${taskforceMembershipId}
        )
        RETURNING id`
    } catch (err) {
      if (isDuplicatePointNameError(err)) {
        throw new DuplicateEnforcementPointNameError(name)
      }
      throw err
    }
    const row = rows[0]
    if (!row) throw new Error('INSERT 未返回行')
    return row
  }

  async findById(id: number): Promise<PointRow | null> {
    const rows = await this.db.$queryRaw<PointRow[]>`
      SELECT p.id AS id,
             p.name AS name,
             ST_Y(p."location"::geometry) AS lat,
             ST_X(p."location"::geometry) AS lng,
             p."createdAt" AS "createdAt",
             p."organizationId" AS "organizationId",
             p."createdById" AS "createdById",
             p."clearance" AS clearance,
             p."categories" AS categories,
             o."enabled" AS "organizationEnabled"
      FROM "EnforcementPoint" AS p
      JOIN "Organization" AS o ON o."id" = p."organizationId"
      WHERE p.id = ${id}`
    return rows[0] ?? null
  }

  async findNearby(center: LatLng, radiusM: number): Promise<NearbyRow[]> {
    return this.db.$queryRaw<NearbyRow[]>`
      SELECT p.id AS id,
             p.name AS name,
             ST_Y(p."location"::geometry) AS lat,
             ST_X(p."location"::geometry) AS lng,
             ST_Distance(
               p."location",
               ST_SetSRID(ST_Point(${center.lng}, ${center.lat}), 4326)::geography
             ) AS distance_m,
             p."createdAt" AS "createdAt",
             p."organizationId" AS "organizationId",
             p."createdById" AS "createdById",
             p."clearance" AS clearance,
             p."categories" AS categories,
             o."enabled" AS "organizationEnabled"
      FROM "EnforcementPoint" AS p
      JOIN "Organization" AS o ON o."id" = p."organizationId"
      WHERE ST_DWithin(
        p."location",
        ST_SetSRID(ST_Point(${center.lng}, ${center.lat}), 4326)::geography,
        ${radiusM}
      )
      ORDER BY distance_m ASC`
  }

  /** EXPLAIN 证据：断言空间查询走 GiST 索引（集成测试消费） */
  async explainNearby(center: LatLng, radiusM: number): Promise<string> {
    const rows = await this.db.$queryRaw<{ 'QUERY PLAN': unknown }[]>`
      EXPLAIN (ANALYZE, FORMAT JSON)
      SELECT id FROM "EnforcementPoint"
      WHERE ST_DWithin("location", ST_SetSRID(ST_Point(${center.lng}, ${center.lat}), 4326)::geography, ${radiusM})`
    return JSON.stringify(rows)
  }

  async bulkInsertForExplain(namePrefix: string, center: LatLng, count: number): Promise<number> {
    // 密集簇（中心 ~1km 内）+ 远处散点混合，让规划器有真实选择空间。
    // 与迁移后的旧记录同形：归根，没有创建人，标记为常规。
    const n = await this.db.$executeRaw`
      INSERT INTO "EnforcementPoint"
        ("name", "location", "organizationId", "createdById", "clearance", "categories")
      SELECT ${namePrefix} || g,
             ST_SetSRID(
               ST_Point(
                 ${center.lng} + 0.010 * sin(g * 1.7) * (0.15 + 0.85 * (g % 7) / 7.0),
                 ${center.lat} + 0.008 * cos(g * 2.3) * (0.15 + 0.85 * (g % 5) / 5.0)
               ), 4326)::geography,
             root."id",
             NULL,
             'routine',
             ARRAY[]::TEXT[]
      FROM generate_series(1, ${count}) AS g
      CROSS JOIN (SELECT "id" FROM "Organization" WHERE "isRoot") AS root`
    await this.db.$executeRaw`ANALYZE "EnforcementPoint"`
    return n
  }

  /** 测试自清理：按统一前缀删除（starts_with 免 LIKE 转义），返回删除行数 */
  async deleteByNamePrefix(prefix: string): Promise<number> {
    return this.db.$executeRaw`DELETE FROM "EnforcementPoint" WHERE starts_with(name, ${prefix})`
  }

  /** 清理断言：按统一前缀计数（应归 0） */
  async countByNamePrefix(prefix: string): Promise<number> {
    const rows = await this.db.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM "EnforcementPoint" WHERE starts_with(name, ${prefix})`
    return Number(rows[0]?.n ?? 0)
  }

  async affiliationsFor(userId: string): Promise<PointAffiliationRow[]> {
    const rows = await this.db.organizationAffiliation.findMany({
      where: { userId },
      select: {
        id: true,
        organizationId: true,
        dataScope: true,
        organization: { select: { enabled: true } },
        grants: {
          select: {
            role: {
              select: {
                id: true,
                enabled: true,
                clearance: true,
                categories: true,
                permissions: { select: { permissionId: true } },
              },
            },
          },
        },
      },
    })
    const affiliations: PointAffiliationRow[] = rows.map((row) => ({
      id: row.id,
      organizationId: row.organizationId,
      organizationEnabled: row.organization.enabled,
      dataScope: row.dataScope,
      roles: row.grants.map((grant) => ({
        id: grant.role.id,
        enabled: grant.role.enabled,
        clearance: grant.role.clearance,
        categories: grant.role.categories,
        permissions: grant.role.permissions.map((item) => item.permissionId),
      })),
    }))
    const memberships = await this.db.taskforceMembership.findMany({
      where: { userId, taskforce: { status: 'active' } },
      select: {
        id: true,
        taskforce: {
          select: {
            organizations: {
              select: { organizationId: true },
            },
          },
        },
        grants: {
          select: {
            role: {
              select: {
                id: true,
                enabled: true,
                clearance: true,
                categories: true,
                permissions: { select: { permissionId: true } },
              },
            },
          },
        },
      },
    })
    for (const membership of memberships) {
      const reach = membership.taskforce.organizations
      const anchor = reach[0]
      if (!anchor) continue
      affiliations.push({
        id: membership.id,
        organizationId: anchor.organizationId,
        organizationEnabled: true,
        dataScope: 'org',
        reachOrganizationIds: reach.map((org) => org.organizationId),
        roles: membership.grants.map((grant) => ({
          id: grant.role.id,
          enabled: grant.role.enabled,
          clearance: grant.role.clearance,
          categories: grant.role.categories,
          permissions: grant.role.permissions.map((item) => item.permissionId),
        })),
      })
    }
    return affiliations
  }

  async organizationOf(id: string): Promise<{ id: string; enabled: boolean } | null> {
    return this.db.organization.findUnique({
      where: { id },
      select: { id: true, enabled: true },
    })
  }

  async parentMap(): Promise<Map<string, string | null>> {
    const rows = await this.db.organization.findMany({
      select: { id: true, parentId: true },
    })
    return new Map(rows.map((row) => [row.id, row.parentId]))
  }

  async actorOf(userId: string): Promise<{ loginName: string; displayName: string } | null> {
    return this.db.user.findUnique({
      where: { id: userId },
      select: { loginName: true, displayName: true },
    })
  }

  /** 标记与审计同一事务。审计写不进去时这一笔回滚，标记保持原样。 */
  async assignMark(
    input: {
      pointId: number
      before: SecurityMark
      after: SecurityMark
      occurredAt: Date
      actorLogin: string
      actorDisplay: string
    },
    auditFailure: AuditFailure,
  ): Promise<void> {
    await this.db.$transaction(async (tx) => {
      if (auditFailure.failNext()) throw new Error('审计写入失败')
      const updated = await tx.$executeRaw`
        UPDATE "EnforcementPoint"
        SET clearance = ${input.after.clearance},
            categories = ${[...input.after.categories]}::TEXT[]
        WHERE id = ${input.pointId}
          AND clearance = ${input.before.clearance}
          AND categories = ${[...input.before.categories]}::TEXT[]`
      if (updated !== 1) throw new Error('点位标记已变化')
      await tx.auditRecord.create({
        data: {
          occurredAt: input.occurredAt,
          eventType: 'point.mark-assigned',
          success: true,
          actorLogin: input.actorLogin,
          actorDisplay: input.actorDisplay,
          beforeSnapshot: { mark: { clearance: input.before.clearance, categories: [...input.before.categories] } },
          afterSnapshot: {
            mark: { clearance: input.after.clearance, categories: [...input.after.categories] },
            pointId: input.pointId,
          },
        },
      })
    })
  }

  async recordDenial(input: {
    occurredAt: Date
    actorLogin: string
    actorDisplay: string
    /** 还没查到点位就被拒时为空：快照不写点位 id。 */
    pointId: number | null
    reason: string
  }): Promise<void> {
    await this.db.auditRecord.create({
      data: {
        occurredAt: input.occurredAt,
        eventType: 'point.denied',
        success: false,
        actorLogin: input.actorLogin,
        actorDisplay: input.actorDisplay,
        afterSnapshot:
          input.pointId === null
            ? { reason: input.reason }
            : { reason: input.reason, pointId: input.pointId },
      },
    })
  }

  async recordEvidenceDenial(input: {
    occurredAt: Date
    actorLogin: string
    actorDisplay: string
    evidenceId: string | null
    reason: string
  }): Promise<void> {
    await this.db.auditRecord.create({
      data: {
        occurredAt: input.occurredAt,
        eventType: 'evidence.denied',
        success: false,
        actorLogin: input.actorLogin,
        actorDisplay: input.actorDisplay,
        afterSnapshot:
          input.evidenceId === null
            ? { reason: input.reason }
            : { reason: input.reason, evidenceId: input.evidenceId },
      },
    })
  }
}
