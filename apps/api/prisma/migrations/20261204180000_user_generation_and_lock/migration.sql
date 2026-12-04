-- 步骤凭证重查用的世代号与锁定解开时刻（#158）。
-- 锁定策略本身不在这一票。到期拿记下的时刻和注入时钟比。

ALTER TABLE "User" ADD COLUMN "generation" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "User" ADD COLUMN "lockedUntil" TIMESTAMP(3);

ALTER TABLE "StepCredential" ADD COLUMN "generation" INTEGER NOT NULL DEFAULT 0;
