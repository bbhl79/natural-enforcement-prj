// 「至少留一名启用的三员持有者」的串行化（规格 §11）。
// 持有者跨 User、OrganizationAffiliation、RoleGrant 三张表，要锁的行集随操作而变，
// 所以不锁行，改用一把事务级的建议锁：停用用户、解除归属、解除授予进入事务后先拿同一把锁，
// 「数一遍再写」因此是原子的。锁随事务提交或回滚自动释放，不会像会话级锁那样漏在池化的连接上；
// 三处都先拿锁再碰行，互相之间也不会死锁。
import type { PrismaService } from '../prisma/prisma.service.js'

const PRESET_HOLDER_LOCK_KEY = 1_152_024_000_001

type LockableTx = Pick<PrismaService, '$queryRawUnsafe'>

/** pg_advisory_xact_lock 返回 void，Prisma 读不了，转成文本。 */
export async function lockPresetHolders(tx: LockableTx): Promise<void> {
  await tx.$queryRawUnsafe(`SELECT pg_advisory_xact_lock(${PRESET_HOLDER_LOCK_KEY})::text`)
}
