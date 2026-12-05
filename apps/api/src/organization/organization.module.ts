import { Module } from '@nestjs/common'
import { OrganizationController } from './organization.controller.js'
import { OrganizationGuard } from './organization.guard.js'

// 会话来自全局 AuthModule。不在这里再导入静态 AuthModule。
@Module({
  controllers: [OrganizationController],
  providers: [OrganizationGuard],
})
export class OrganizationModule {}
