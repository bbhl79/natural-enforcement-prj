import { Injectable } from '@nestjs/common'
import type { OrganizationList, OrganizationNode } from '@ne/contracts'
import { PrismaService } from '../prisma/prisma.service.js'

@Injectable()
export class OrganizationService {
  constructor(private readonly db: PrismaService) {}

  async list(): Promise<OrganizationList> {
    const rows = await this.db.organization.findMany({
      select: {
        id: true,
        displayName: true,
        parentId: true,
        enabled: true,
        isRoot: true,
      },
      orderBy: { createdAt: 'asc' },
    })
    const organizations: OrganizationNode[] = rows.map((row) => ({
      id: row.id,
      displayName: row.displayName,
      parentId: row.parentId,
      enabled: row.enabled,
      isRoot: row.isRoot,
      disabledReason: row.enabled ? null : 'self',
    }))
    return { organizations }
  }
}
