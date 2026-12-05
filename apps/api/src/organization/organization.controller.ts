import { Controller, Get, UseGuards } from '@nestjs/common'
import { ApiBearerAuth, ApiForbiddenResponse, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger'
import { HttpErrorSchema, ORGANIZATION_ROUTES, OrganizationListSchema, type OrganizationList } from '@ne/contracts'
import { ApiContractResponse } from '../common/api-contract.decorator.js'
import { OrganizationGuard } from './organization.guard.js'
import { OrganizationService } from './organization.service.js'

@ApiTags('admin-organizations')
@ApiBearerAuth('bearer')
@UseGuards(OrganizationGuard)
@Controller(ORGANIZATION_ROUTES.base)
export class OrganizationController {
  constructor(private readonly orgs: OrganizationService) {}

  @Get()
  @ApiContractResponse({
    status: 200,
    description: '组织树的全部节点',
    schema: OrganizationListSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '不是管理会话，或没有查看组织的权限', standardSchema: HttpErrorSchema })
  list(): Promise<OrganizationList> {
    return this.orgs.list()
  }
}
