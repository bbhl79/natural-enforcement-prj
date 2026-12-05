// 组织管理（#171，规格 §12、§16、§17、§22）。
// 组织树只增加节点。根不可建、不可停用。停用与重新启用要免问窗口。
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { INestApplication } from '@nestjs/common'
import { createApp } from '../src/bootstrap.js'

const ctx: { app?: INestApplication; baseUrl?: string } = {}

beforeAll(async () => {
  ctx.app = await createApp({ logger: false })
  await ctx.app.listen(0)
  ctx.baseUrl = await ctx.app.getUrl()
})

afterAll(async () => {
  await ctx.app?.close()
})

describe('组织列表要管理会话', () => {
  it('GET /api/admin/orgs 不带管理会话得到 401', async () => {
    const response = await fetch(`${ctx.baseUrl}/api/admin/orgs`)
    expect(response.status).toBe(401)
  })
})
