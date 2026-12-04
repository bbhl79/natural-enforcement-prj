-- 口令更换时刻、管理档判定与近 5 次哈希（#160）。明文不落库。
-- 已应用过旧版 Session 迁移、还没有 previousRefreshHash 的库在这里补上。

ALTER TABLE "Session" ADD COLUMN IF NOT EXISTS "previousRefreshHash" TEXT;

ALTER TABLE "User" ADD COLUMN "passwordChangedAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN "passwordMeetsAdminTier" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "PasswordHistory" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PasswordHistory_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "PasswordHistory_userId_createdAt_idx" ON "PasswordHistory"("userId", "createdAt");

ALTER TABLE "PasswordHistory" ADD CONSTRAINT "PasswordHistory_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "StepCredential" ADD COLUMN "failures" INTEGER NOT NULL DEFAULT 0;
